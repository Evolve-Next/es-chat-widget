# Deploying and publishing

Releases are driven by pushing to branches. Work lands on `master` through PRs; promote a commit by pushing it to a
release branch.

| Push to      | Workflow                | What happens                                                                                                                              |
| ------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| any PR       | `ci.yml`                | check + Storybook build + Web chat browser tests; a Firebase preview channel (7 days) with the PR's production build, URL in a PR comment |
| `master`     | `storybook.yml`         | check + Storybook published to GitHub Pages                                                                                               |
| `staging`    | `deploy-staging.yml`    | check + **staging** build (`stg-api.e-so.in`) to Firebase channel `staging` (refreshed on every push)                                     |
| `production` | `deploy-production.yml` | check + **live CDN** deploy (`cdn.easysocial.in`, `cdn.msgmaker.in`), check both serve it, tag `v<version>`                               |
| `npm`        | `publish-npm.yml`       | check + `npm publish` of `easysocial-chat-widget@<version>` if that version isn't on npm yet                                              |

Every workflow runs the full `npm run check` first, so a red check never deploys.

What gets deployed is `hosting/`, which `npm run build` puts together from the two products: the WhatsApp widget's four
files at the root, byte for byte as in `dist/`, and Web chat under `/webchat/v1/`. One deploy updates both. Every file is
cached for an hour, so for that long a page can run the previous Web chat loader with the new `app.js`, or the other way
round. `tests/dist/webchat.test.ts` checks the folder.

The CDN root (`/` and `/index.html`) 301-redirects to `/es.chat.min.js` (`firebase.json`).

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

1. **Firebase auth for the deploy workflows** — either secret works; the service account wins when both are set.
   - `FIREBASE_TOKEN` (in use): a `firebase login:ci` token for a Google account with deploy rights on
     `app-easysocial`, the same approach as the `app` repo. Each `login:ci` run issues a separate token, so creating
     one doesn't affect other projects' tokens or the local CLI login. Firebase has deprecated `login:ci` tokens, and
     the token acts as that person's account. Rotate: run `firebase login:ci`, `gh secret set FIREBASE_TOKEN`, then
     revoke only the old token with `firebase logout --token <old>`. **Don't** remove "Firebase CLI" under Google
     Account → Third-party access: that revokes every Firebase CLI token of the account, other repos' deploys included.
   - `FIREBASE_SERVICE_ACCOUNT` (preferred, pending): `github-es-chat-deploy@app-easysocial.iam.gserviceaccount.com`
     exists, but a project **Owner** must grant it `roles/firebasehosting.admin`, `roles/serviceusage.apiKeysViewer` and
     `roles/run.viewer` (Editors can't change IAM). Then create a JSON key, `gh secret set FIREBASE_SERVICE_ACCOUNT <
key.json`, delete the file, and remove `FIREBASE_TOKEN`. PR preview channels (`ci.yml`) only run with this secret.

   Without either secret, deploy steps are skipped with a warning; deploy by hand with `npm run deploy` (live) or
   `npm run build:staging && rm -rf hosting && mv hosting-staging hosting && firebase hosting:channel:deploy staging --expires 30d`.

2. **npm** — automated: the repository secret `NPM_TOKEN` (an npm token of `ankit5hukla` that can publish
   `easysocial-chat-widget`) and the variable `NPM_PUBLISH_ENABLED=true`. Pushing to `npm` checks the token, then
   publishes `package.json`'s version with provenance if it isn't on npm yet. npm restricts tokens that bypass 2FA from
   direct publishing in Jan 2027: before then, add trusted publishing on npmjs.com → package → Settings → Trusted
   publishing (GitHub Actions, `Evolve-Next/es-chat-widget`, workflow `publish-npm.yml`, environment `npm`) and delete
   `NPM_TOKEN`. Rotate the token on npmjs.com → Access Tokens, then `gh secret set NPM_TOKEN`.
3. **GitHub Pages** — done (Source: GitHub Actions).
4. Optional: protect `production` and `npm` (Settings → Branches) so only maintainers can push, and add required reviewers
   to the `production` environment for a second pair of eyes.

The Firebase preview channels serve the widget files at their channel URL, so test a build with
`<script src="https://<channel-url>/es.chat.min.js?t=TOKEN"></script>` on any page. Web chat is at
`https://<channel-url>/webchat/v1/chat.js`; it only shows on a domain that the business has approved.
