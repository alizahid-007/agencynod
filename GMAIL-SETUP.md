# Set up Gmail

Do this once for the server. Your customers then only press "Connect Gmail". Google changes its screens now and then, so names may differ slightly.

1. Open https://console.cloud.google.com and create a project, for example "MorningDesk".
2. In **APIs & Services > Library**, find **Gmail API** and enable it.
3. Open **Google Auth Platform** (it may be called **OAuth consent screen**) and fill in the app name and your contact email. For the audience, choose:
   - **Internal** if you have Google Workspace and only your own company will use it.
   - **External** for anyone else.
4. Under **Data Access**, add the scope `https://www.googleapis.com/auth/gmail.readonly`.
5. If you chose External, open **Audience** and add each Gmail address you will test with under **Test users**.
6. Under **Clients**, create a client of type **Web application**. Add this authorized redirect URI exactly:

   `http://localhost:4880/google/callback`

7. Copy `.env.example` to `.env` and paste in the client ID and client secret. Do not share them, and do not commit `.env`.
8. Restart with `start.cmd` or `npm start`. The first line should say "Gmail ready".
9. In MorningDesk, open **Settings > Connect Gmail** and allow access. If Google warns that the app is not verified, that is expected while testing your own app.
10. On each client's page, enter their email addresses. Then choose **Settings > Read new email**.

## Limits while testing

- With an External app in "Testing", Google ends each connection after 7 days. MorningDesk then shows a warning, and you connect again.
- At most 100 people can connect before Google verifies the app.

## Before selling it

Reading Gmail is a "restricted" permission. For a public app Google asks for app verification, including a demonstration video, plus a security assessment by an approved company that is repeated every year. Check the current rules and get a price before you promise Gmail to customers:

- https://support.google.com/cloud/answer/13464321
- https://support.google.com/cloud/answer/13465431

You also need a privacy policy. It must say that email is read and stored, and that it is sent to Anthropic when a customer turns Claude on. Google limits how Gmail data may be used and passed on, so check that wording against its policy.

## If something goes wrong

| Message | What to do |
|---|---|
| `redirect_uri_mismatch` on Google's page | The redirect address in step 6 must match `APP_URL` plus `/google/callback` exactly |
| Access blocked | Add the address as a test user (step 5) |
| The Gmail API is not turned on | Do step 2 and wait a few minutes |
| Google access has ended | Connect again. While testing, this happens every 7 days |
