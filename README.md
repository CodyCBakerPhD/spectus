# spectus
Metaview of cross-org GitHub status for maintenance purposes.

https://CodyCBakerPhD.github.io/spectus shows how the GitHub Actions runs of many repositories have gone: runs over time, each workflow's latest status, a daily status grid, run durations, and which times of day are crowded.
See [Dashboard](docs/dashboard/README.md).

## Where the data is

This repository is only the web page.
What it shows is recorded in a repository such as [spectus-data](https://github.com/CodyCBakerPhD/spectus-data), which is configured with the organizations and repositories to scan, has [spectus-scan](https://github.com/CodyCBakerPhD/spectus-scan) scan them every hour, and keeps the records.

Anyone can make one of their own from [spectus-template](https://github.com/CodyCBakerPhD/spectus-template) and look at it on the same page: the **con/figure** tab is where to say which it is, and the browser remembers.
A link with `?source=owner/repository` shows another.
