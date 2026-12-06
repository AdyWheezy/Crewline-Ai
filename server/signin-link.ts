/**
 * Forgot your password? Run this on the server to get a single-use sign-in link for the owner:
 *
 *   docker compose exec app node server/signin-link.ts     (Docker)
 *   npm run signin-link                                    (running from source)
 *
 * Open the link on your Crewline address, set a new password, and you're signed in. It works once and
 * expires in 24 hours. Making a new one cancels any earlier link.
 */
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { createSigninLink } from './auth.ts';

const db = await openDb(loadConfig({ log: false }));
try {
  const link = await createSigninLink(db);
  if (!link) {
    console.log('There is no owner account yet. Open Crewline in a browser to create it.');
  } else {
    console.log(`A sign-in link for ${link.email}. It works once and expires in 24 hours.`);
    console.log(`Open your Crewline address followed by: /#reset=${link.token}`);
  }
} finally {
  await db.close();
}
