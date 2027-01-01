"""
A small client for the GitHub REST and GraphQL APIs.

REST requests are made conditional whenever an ETag is known for them: GitHub answers an unchanged resource with
`304 Not Modified`, which does not count against the rate limit. Every request is retried on server errors, and GitHub's
secondary rate limits are waited out; one that persists, or running out of the primary rate limit, raises
`RateLimitError` so a scan can stop and keep what it has.
"""

import dataclasses
import datetime
import http
import http.client
import json
import threading
import time
import typing
import urllib.error
import urllib.request

from .cache import Cache

API_URL = "https://api.github.com"
GRAPHQL_URL = f"{API_URL}/graphql"

JSON = typing.Any

_RETRIES = 4
_LONGEST_WAIT_SECONDS = 120
# A GraphQL query that asks for a node that no longer exists still answers for every other node
_TOLERATED_GRAPHQL_ERRORS = frozenset({"NOT_FOUND"})
# GitHub's documentation and its answers spell this differently
_RATE_LIMIT_GRAPHQL_ERRORS = frozenset({"RATE_LIMIT", "RATE_LIMITED", "graphql_rate_limit"})


class GitHubError(RuntimeError):
    """A request to GitHub that failed."""

    def __init__(self, message: str, /, *, status: int | None = None, is_unexplained: bool = False) -> None:
        super().__init__(message)
        # None if no response was received
        self.status = status
        # Whether GraphQL answered with an error that says nothing but that something went wrong
        self.is_unexplained = is_unexplained

    @property
    def is_outage(self) -> bool:
        """Whether GitHub failed to answer, rather than answering that the request cannot be fulfilled."""
        return self.is_unexplained or self.status is None or self.status >= http.HTTPStatus.INTERNAL_SERVER_ERROR


class RateLimitError(GitHubError):
    """A rate limit that will not pass soon: the primary one is exhausted, or a secondary one persists."""


@dataclasses.dataclass(frozen=True)
class HttpResponse:
    """What a transport returns: the status, the headers (with lowercase names), and the raw body."""

    status: int
    headers: dict[str, str]
    body: bytes


class Transport(typing.Protocol):
    """Sends one HTTP request; swapped out in tests."""

    def __call__(self, *, method: str, url: str, headers: dict[str, str], body: bytes | None) -> HttpResponse:
        """Send the request and return the response, whatever its status."""


def urllib_transport(*, method: str, url: str, headers: dict[str, str], body: bytes | None) -> HttpResponse:
    """Send a request to the GitHub API with `urllib`."""
    if not url.startswith(f"{API_URL}/"):
        message = f"Refusing to request a URL outside of {API_URL}: {url}"
        raise ValueError(message)

    request = urllib.request.Request(url=url, method=method, headers=headers, data=body)  # noqa: S310 (checked above)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:  # noqa: S310 (scheme is checked above)
            return HttpResponse(
                status=response.status,
                headers={key.lower(): value for key, value in response.headers.items()},
                body=response.read(),
            )
    except urllib.error.HTTPError as exception:
        # urllib raises for every status of 300 and above, including the 304 a conditional request hopes for
        return HttpResponse(
            status=exception.code,
            headers={key.lower(): value for key, value in exception.headers.items()},
            body=exception.read(),
        )


@dataclasses.dataclass
class Usage:
    """What a client has spent, for the scan summary."""

    rest_requests: int = 0
    rest_not_modified: int = 0
    graphql_requests: int = 0
    graphql_points: int = 0
    graphql_points_remaining: int | None = None


@dataclasses.dataclass(frozen=True)
class RestResult:
    """A REST response: its JSON body, its ETag, its next page, and whether it changed since the ETag sent."""

    data: JSON
    etag: str | None
    next_url: str | None
    modified: bool


def _next_link(link_header: str, /) -> str | None:
    for part in link_header.split(","):
        url, _, parameters = part.partition(";")
        if 'rel="next"' in parameters:
            return url.strip().removeprefix("<").removesuffix(">")
    return None


def _graphql_errors(response: HttpResponse, /) -> list[JSON]:
    """List the errors a GraphQL response reports with a status of 200; a REST response has none."""
    if response.status != http.HTTPStatus.OK or b'"errors"' not in response.body:
        return []
    payload = json.loads(response.body)
    errors = payload.get("errors") if isinstance(payload, dict) else None
    return errors if isinstance(errors, list) else []


class GitHubClient:
    """Authenticated access to the GitHub API, with conditional REST requests and cached GraphQL queries."""

    def __init__(
        self,
        *,
        token: str,
        cache: Cache,
        transport: Transport = urllib_transport,
        sleep: typing.Callable[[float], None] = time.sleep,
        now: typing.Callable[[], datetime.datetime] = lambda: datetime.datetime.now(tz=datetime.UTC),
    ) -> None:
        self._token = token
        self._cache = cache
        self._transport = transport
        self._sleep = sleep
        self._now = now
        # REST requests are made from several threads at once
        self._lock = threading.Lock()
        self.usage = Usage()

    def _send(
        self,
        *,
        method: str,
        url: str,
        headers: dict[str, str],
        body: bytes | None = None,
        retries: int = _RETRIES,
    ) -> HttpResponse:
        headers = {
            "Authorization": f"bearer {self._token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "spectus-scan",
            **headers,
        }
        failures = waits = 0
        while True:
            try:
                response = self._transport(method=method, url=url, headers=headers, body=body)
            # A connection that drops while the response is being read raises an HTTPException
            except (OSError, http.client.HTTPException) as exception:
                if failures == retries:
                    message = f"{method} {url} failed: {exception!r}"
                    raise GitHubError(message) from exception
                self._sleep(2**failures)
                failures += 1
                continue

            wait = self._wait_for_rate_limit(response)
            if wait is not None:
                if waits == _RETRIES:
                    message = f"GitHub's secondary rate limit persists after {waits} waits"
                    raise RateLimitError(message, status=response.status)
                self._sleep(wait)
                waits += 1
            elif failures == retries or not self._may_pass(response):
                return response
            else:
                self._sleep(2**failures)
                failures += 1

    @staticmethod
    def _may_pass(response: HttpResponse, /) -> bool:
        """Whether a request may succeed when it is repeated: after a server error, or an unexplained GraphQL one."""
        errors = _graphql_errors(response)
        is_unexplained = bool(errors) and not any(error.get("type") for error in errors)
        if response.headers.get("x-ratelimit-remaining") == "0":
            return False
        return is_unexplained or response.status >= http.HTTPStatus.INTERNAL_SERVER_ERROR

    @staticmethod
    def _wait_for_rate_limit(response: HttpResponse, /) -> float | None:
        """Return how long a secondary rate limit asks to wait, or None if this response is not about one."""
        is_refusal = response.status in (http.HTTPStatus.FORBIDDEN, http.HTTPStatus.TOO_MANY_REQUESTS)
        if is_refusal and response.headers.get("x-ratelimit-remaining") == "0":
            reset = int(response.headers.get("x-ratelimit-reset", "0"))
            message = f"Rate limit exhausted until {datetime.datetime.fromtimestamp(reset, tz=datetime.UTC)}"
            raise RateLimitError(message, status=response.status)

        # GraphQL answers this with a 200, too. Only its errors count: the data can hold anything, these words included.
        is_limited = any(
            "secondary rate limit" in str(error.get("message")).lower() for error in _graphql_errors(response)
        ) or (is_refusal and ("retry-after" in response.headers or b"secondary rate limit" in response.body.lower()))
        if not is_limited:
            return None
        # Without the header, GitHub asks for a wait of at least a minute
        return min(float(response.headers.get("retry-after", "60")), _LONGEST_WAIT_SECONDS)

    def rest(self, path_or_url: str, /, *, etag: str | None = None) -> RestResult:
        """
        Make a GET request to the REST API, conditional on `etag` if one is given.

        An unchanged resource comes back with `modified` False and no data.
        """
        url = path_or_url if path_or_url.startswith(API_URL) else f"{API_URL}{path_or_url}"
        response = self._send(method="GET", url=url, headers={"If-None-Match": etag} if etag else {})
        with self._lock:
            self.usage.rest_requests += 1
            if response.status == 304:
                self.usage.rest_not_modified += 1
        next_url = _next_link(response.headers.get("link", ""))
        if response.status == 304:
            return RestResult(data=None, etag=etag, next_url=next_url, modified=False)
        if response.status != 200:
            message = f"GET {url} returned {response.status}: {response.body[:500]!r}"
            raise GitHubError(message, status=response.status)

        return RestResult(
            data=json.loads(response.body),
            etag=response.headers.get("etag"),
            next_url=next_url,
            modified=True,
        )

    def rest_cached(self, path_or_url: str, /) -> RestResult:
        """Make a GET request to the REST API through the cache: a resource that has not changed is served from it."""
        url = path_or_url if path_or_url.startswith(API_URL) else f"{API_URL}{path_or_url}"
        cached = self._cache.rest.get(url)
        result = self.rest(url, etag=cached["etag"] if cached else None)
        if not result.modified and cached is not None:
            return dataclasses.replace(result, data=cached["data"], next_url=cached["next_url"])

        if result.etag is not None:
            self._cache.rest[url] = {"etag": result.etag, "data": result.data, "next_url": result.next_url}
        return result

    def rest_all_pages(self, path: str, /, *, key: str) -> list[JSON]:
        """Collect the items under `key` from every page of a paginated REST resource, through the cache."""
        items: list[JSON] = []
        next_url: str | None = path
        while next_url is not None:
            result = self.rest_cached(next_url)
            items += result.data[key]
            next_url = result.next_url
        return items

    def graphql(
        self,
        query: str,
        /,
        variables: dict[str, JSON] | None = None,
        *,
        retries: int = _RETRIES,
    ) -> JSON:
        """
        Run a GraphQL query and return its data.

        Errors about nodes that do not exist are tolerated, leaving those nodes null in the data; any other error
        raises. A query that could be split instead of repeated is better given few `retries`.
        """
        response = self._send(
            method="POST",
            url=GRAPHQL_URL,
            headers={"Content-Type": "application/json"},
            body=json.dumps({"query": query, "variables": variables or {}}).encode(),
            retries=retries,
        )
        self.usage.graphql_requests += 1
        if response.status != 200:
            message = f"GraphQL query returned {response.status}: {response.body[:500]!r}"
            raise GitHubError(message, status=response.status)

        payload = json.loads(response.body)
        errors = payload.get("errors") or []
        if any(_RATE_LIMIT_GRAPHQL_ERRORS & {error.get("type"), error.get("code")} for error in errors) or (
            errors and response.headers.get("x-ratelimit-remaining") == "0"
        ):
            message = "GraphQL rate limit exhausted"
            raise RateLimitError(message, status=response.status)
        fatal = [error for error in errors if error.get("type") not in _TOLERATED_GRAPHQL_ERRORS]
        data = payload.get("data")
        if fatal or data is None:
            message = f"GraphQL query failed: {json.dumps(fatal or errors)[:1000]}"
            is_unexplained = not any(error.get("type") for error in fatal)
            raise GitHubError(message, status=response.status, is_unexplained=is_unexplained)

        rate_limit = data.get("rateLimit") or {}
        self.usage.graphql_points += rate_limit.get("cost", 0)
        self.usage.graphql_points_remaining = rate_limit.get("remaining", self.usage.graphql_points_remaining)
        return data
