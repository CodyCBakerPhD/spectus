# Changelog

## Upcoming

#### 🚀 Enhancement

- Added a GitHub Pages dashboard of GitHub Actions runs, read from a repository that records them, made from [spectus-template](https://github.com/CodyCBakerPhD/spectus-template), which its user chooses. ([#2](https://github.com/CodyCBakerPhD/spectus/pull/2))
- Added signing in to GitHub with a token, and the **con/figure** tab, where users say which repository holds their records; before that, nothing is shown. ([#5](https://github.com/CodyCBakerPhD/spectus/pull/5))
- Added **Sign in with GitHub**, for which a small worker in `sign-in/` trades GitHub's code for a token that expires after 8 hours. ([#6](https://github.com/CodyCBakerPhD/spectus/pull/6))

#### 🏠 Internal

- Moved the workflow that keeps scheduled workflows alive to [spectus-scan](https://github.com/CodyCBakerPhD/spectus-scan), since this repository is only the web page. ([#4](https://github.com/CodyCBakerPhD/spectus/pull/4))
