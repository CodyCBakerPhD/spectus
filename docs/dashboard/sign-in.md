# Signing in with GitHub

The page offers **Sign in with GitHub** once a GitHub App is registered for it and the worker in [`sign-in/`](../../sign-in) is deployed.
Until then, signing in takes a personal access token.

A page cannot do this by itself: trading the code that GitHub sends a user back with for a token takes the app's secret, and GitHub does not let pages read the answer.
The worker does that, and nothing else.

## What the token can do

- It can do what the app may do, in the repositories that the app is installed on, by whomever, and that the user has access to themselves, such as those of their organizations.
  Where it is installed on none of them, it only says who the user is.
- It expires after 8 hours.
  GitHub also gives a refresh token that is good for six months, which the worker throws away, so that it never gets to a browser.
  Signing in again is a click.
- Signing out has GitHub forget it, and those of all other open tabs.
  If GitHub cannot be told, the page says so.

## Setup

1. **Register the app** with [this link](https://github.com/settings/apps/new?name=con-spectus&description=Keeps+an+eye+on+the+GitHub+Actions+of+your+repositories.&url=https%3A%2F%2Fcodycbakerphd.github.io%2Fspectus%2F&callback_urls%5B%5D=https%3A%2F%2Fcodycbakerphd.github.io%2Fspectus%2F&public=true&webhook_active=false&actions=write&contents=write), where everything is filled in, and **Create GitHub App**.
   It asks for read and write access to actions and contents, and may be installed by anybody.
   On the page that follows, copy the **Client ID**, and **Generate a new client secret**.
2. **At [Cloudflare](https://dash.cloudflare.com/sign-up)**, a free account will do.
   Open **Workers & Pages** once, which has you choose a `workers.dev` subdomain, and copy the **Account ID** from there.
   Under [My Profile > API Tokens](https://dash.cloudflare.com/profile/api-tokens), create a token from the template **Edit Cloudflare Workers**.
3. **In this repository**, under [Settings > Secrets and variables > Actions](https://github.com/CodyCBakerPhD/spectus/settings/secrets/actions), add

   | Kind | Name | Value |
   | --- | --- | --- |
   | Secret | `CLOUDFLARE_ACCOUNT_ID` | the account ID |
   | Secret | `CLOUDFLARE_API_TOKEN` | the API token |
   | Secret | `SPECTUS_APP_CLIENT_SECRET` | the client secret |
   | Variable | `SPECTUS_APP_CLIENT_ID` | the client ID |

4. **Run `Deploy sign-in`** from the Actions tab.
   Its summary gives the address of the worker, such as `https://con-spectus-sign-in.example.workers.dev`.
5. **Add the variable `SPECTUS_SIGN_IN_URL`** with that address, and run `Refresh pages`.

The worker is deployed again whenever it changes on `main`.
After changing any of these secrets or the client ID, run `Deploy sign-in` again, and delete an old client secret only after that.

It answers only pages at `https://{owner}.github.io`.
For a site at another address, register that as the app's callback URL, and change `origin` in `sign-in.yml`.

## How it works

1. The page makes up a `state` and a [PKCE](https://datatracker.ietf.org/doc/html/rfc7636) verifier, keeps both for the tab, and goes to the worker's `/authorize`, which leads on to GitHub.
2. GitHub sends the user back to the site with a code, and with the `state`, without which the page ignores it.
3. The page sends the code and the verifier to the worker's `/token`, which adds the app's secret and has GitHub trade them for a token.
4. To sign out, the page sends the token to the worker's `/revoke`.

The worker keeps nothing and logs nothing.
Somebody else who gets hold of a code cannot trade it without the verifier, which never leaves the tab before that.
