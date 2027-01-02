# Changelog

## Upcoming

#### 🚀 Enhancement

- Added a GitHub Pages dashboard of GitHub Actions runs, read from a repository that records them, made from [spectus-template](https://github.com/CodyCBakerPhD/spectus-template), which its user chooses. ([#2](https://github.com/CodyCBakerPhD/spectus/pull/2))
- Added the settings on the **con/figure** tab, where users say which repository holds their records and enter a token for GitHub; before that, nothing is shown. ([#5](https://github.com/CodyCBakerPhD/spectus/pull/5))
- Added a **Keepalive** section to the actions tab, which shows when each scheduled workflow was last pinged to keep GitHub from turning it off. ([#8](https://github.com/CodyCBakerPhD/spectus/pull/8))

#### 🏠 Internal

- Moved the workflow that keeps scheduled workflows alive to [spectus-scan](https://github.com/CodyCBakerPhD/spectus-scan), since this repository is only the web page. ([#4](https://github.com/CodyCBakerPhD/spectus/pull/4))
