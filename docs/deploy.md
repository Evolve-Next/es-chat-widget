# Deploying and publishing

Releases are driven by pushing to branches. Work lands on `master` through PRs; promote a commit by pushing it to a
release branch.

| Push to      | Workflow                | What happens                                                                                                     |
| ------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| any PR       | `ci.yml`                | check + Storybook build; a Firebase preview channel (7 days) with the PR's production build, URL in a PR comment |
| `master`     | `storybook.yml`         | check + Storybook published to GitHub Pages                                                                      |
| `staging`    | `deploy-staging.yml`    | check + **staging** build (`stg-api.e-so.in`) to Firebase channel `staging` (refreshed on every push)            |
| `production` | `deploy-production.yml` | check + **live CDN** deploy (`cdn.easysocial.in`, `cdn.msgmaker.in`), then tag `v<version>`                      |
| `npm`        | `publish-npm.yml`       | check + `npm publish` of `easysocial-chat-widget@<version>` if that version isn't on npm yet                     |

Every workflow runs the full `npm run check` first, so a red check never deploys.

## Promote a release

```bash
npm version minor                 # bumps package.json; the version lands in every file's banner
git push origin master            # via PR in practice

git push origin master:staging    # test on the staging channel
git push origin master:production # live on every customer site within an hour (max-age=3600)
git push origin master:npm        # publish the same version to npm
```

Roll back production by pushing the previous tag: `git push --force origin v1.0.0:production`, or use Firebase Hosting's
release history.

## One-time setup

1. **Firebase service account** (Google Cloud Console → project `app-easysocial` → IAM → Service accounts): create
   `github-es-chat-widget` with the **Firebase Hosting Admin** role, create a JSON key, and save it as the repository
   secret `FIREBASE_SERVICE_ACCOUNT`. Until it exists, the deploy steps are skipped with a warning.
2. **npm**: publish once by hand (`npm login`, `npm run build`, `npm publish --access public`), then on npmjs.com →
   package → Settings → Trusted publishing, add GitHub Actions for `Evolve-Next/es-chat-widget`, workflow
   `publish-npm.yml`, environment `npm`. Set the repository variable `NPM_PUBLISH_ENABLED=true`. (Alternative: an npm
   automation token as secret `NPM_TOKEN`.)
3. **GitHub Pages**: Settings → Pages → Source: GitHub Actions.
4. Optional: protect `production` and `npm` (Settings → Branches) so only maintainers can push, and add required reviewers
   to the `production` environment for a second pair of eyes.

The Firebase preview channels serve the widget files at their channel URL, so test a build with
`<script src="https://<channel-url>/es.chat.min.js?t=TOKEN"></script>` on any page.
