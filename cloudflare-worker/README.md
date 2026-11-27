# Cloudflare free Sandbox delivery pilot

Local project only; this folder is outside the GitHub repository. It contains one French Pop test ringtone converted from the local WAV master to an MP3 with the JPG artwork embedded in its ID3 cover field.

## Free architecture

- Cloudflare Worker static assets host the one downloadable MP3; direct `/assets/*` requests are blocked by the Worker.
- Workers Free provides a daily request allowance and static-asset hosting. Each asset must be at most 25 MiB.
- The Worker verifies the Paddle Sandbox transaction and buyer email through Paddle's API before issuing a signed download URL that expires after 24 hours.
- `/restore` lets a buyer recover a link with their transaction ID and checkout email. No customer account or paid storage is required for this pilot.
- The checkout success callback on the GitHub Pages page still needs the deployed Worker URL added after deployment.
- This free design shows a download link after payment; it does not send the audio as an email attachment. Paddle sends its normal receipt. A separate email service would be needed for automatic delivery emails.

## Secrets to configure before deployment

Set `PADDLE_API_KEY` to a newly-created Sandbox key with only transaction-read and customer-read permissions. Set `DOWNLOAD_TOKEN_SECRET` to a random secret of at least 32 bytes. Do not put credentials in this directory or in Git.

## Deployment

From this directory, run `npx wrangler login`, create a Worker KV-free deployment using `npx wrangler deploy`, and add both secrets with `npx wrangler secret put`. Configure the Paddle Sandbox API key and add the Worker URL to the local website's checkout completion callback. Keep the Worker on Sandbox until the complete test flow succeeds.
