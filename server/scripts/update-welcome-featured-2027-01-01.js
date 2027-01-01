// Welcome email: the "Featured Workouts — coming soon" card becomes a short
// description of Will's Hypertrophy Program (Phase One), and the top (logo, greeting,
// buttons, store badges) matches the website's header and hero.
// The logo and badges are pictures taken from the website, because Gmail removes
// inline SVG: client/public/email-img/{header-logo,app-store-badge,google-play-badge}.png.
// The live email is the 'welcome' row of email_templates in production.
//
// From server/:
//   preview, nothing saved or sent:
//     node --env-file=.env --env-file=.env.production-db scripts/update-welcome-featured-2027-01-01.js
//   --send=<address>  also email the new version to that address (still not saved)
//   --apply           save it, so new sign-ups get it
//   --file=<path>     test on a saved copy of the email instead of the database
// Saves the old and new versions in the temp folder first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const apply = process.argv.includes('--apply');
const to = arg('send');
const file = arg('file');

const EYEBROW = 'Featured Workouts';
const TITLE = "Will's Hypertrophy Program: Phase One";
const b = (text) => `<strong style="color: #fff;">${text}</strong>`;
const BODY = `Phase One is ${b('eight weeks of focused muscle building')}, with six workouts and one rest day each week. Will's approach is simple: keep the workouts the same, train each muscle hard with techniques like rest-pause sets and slow eccentrics, and try to beat your best numbers from week to week. You'll find ${b('demo videos')} in the app and a ${b('downloadable PDF')} to take to the gym. Phase Two coming soon.`;

// The card's small red label, title and paragraph, in that order.
const CARD = /(<p\b[^>]*>)([^<]*)(<\/p>\s*<h3\b[^>]*>)([^<]*)(<\/h3>\s*<p\b[^>]*>)(\s*)((?:(?!<\/p>)[\s\S])*?featured workouts are coming soon(?:(?!<\/p>)[\s\S])*?)(\s*<\/p>)/gi;

// Everything from the start of the email to the first card.
const TOP = /^[\s\S]*?(?=<!-- Featured Workouts)/;
const IMG = 'https://replab-fitness.com/email-img';
const MONO = "font-family: 'JetBrains Mono', 'SF Mono', Consolas, 'Courier New', monospace;";
const HEAD = "font-family: Anton, Impact, 'Arial Narrow Bold', 'Arial Black', sans-serif;";
const NEW_TOP = `
        <style>@import url('https://fonts.googleapis.com/css2?family=Anton&family=JetBrains+Mono:wght@500&display=swap');</style>
        <div style="background: #0a0a0a; margin: 0; padding: 0;">
          <!-- Website header -->
          <table cellpadding="0" cellspacing="0" border="0" role="presentation" width="100%" style="border-collapse: collapse; background: #0a0a0a; border-bottom: 1px solid #222221;">
            <tr>
              <td style="padding: 13px 0 13px 20px; text-align: left; vertical-align: middle;">
                <a href="https://replab-fitness.com" style="text-decoration: none; color: #fff;"><img src="${IMG}/header-logo.png" width="123" height="34" alt="RepLab" style="display: block; border: 0; width: 123px; height: 34px; color: #fff; font-size: 22px; font-weight: 900;"></a>
              </td>
              <td style="padding: 13px 20px 13px 0; text-align: right; vertical-align: middle;">
                <a href="https://replab-fitness.com/login" style="display: inline-block; padding: 12px 22px; background: #e10600; border-radius: 999px; color: #fff; text-decoration: none; ${MONO} font-size: 11px; font-weight: 500; letter-spacing: 0.18em; line-height: 16px; text-transform: uppercase; white-space: nowrap;">Log In</a>
              </td>
            </tr>
          </table>
          <div style="background-color: #0a0a0a; background-image: radial-gradient(520px 460px at 50% 120px, rgba(225,6,0,0.18) 0%, transparent 100%); padding: 36px 16px 48px;">
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; color: #fff;">

              <!-- Greeting, in the style of the website's first screen -->
              <p style="color: #e10600; text-transform: uppercase; ${MONO} letter-spacing: 0.22em; font-size: 11px; margin: 0 0 24px 0; text-align: center;">You're In</p>
              <h1 style="color: #f5f5f2; ${HEAD} font-size: 56px; font-weight: 400; line-height: 1; margin: 0 0 24px 0; letter-spacing: -0.01em; text-align: center; text-transform: uppercase;">Welcome to<br><span style="color: #f5f5f2;">Rep</span><span style="color: #e10600;">Lab.</span></h1>
              <p style="color: #969694; font-size: 17px; line-height: 1.55; margin: 0 auto 32px auto; max-width: 480px; text-align: center;">
                Thanks for signing up. Track every set, hit new PRs, and build the habits that move the needle. Here's a quick tour of what's inside.
              </p>
              <div style="text-align: center; margin: 0 0 24px 0;">
                <a href="https://replab-fitness.com" style="display: inline-block; padding: 15px 28px; background-color: #ef4444; background-image: linear-gradient(90deg, #dc2626 0%, #ef4444 100%); border-radius: 999px; color: #fff; text-decoration: none; ${MONO} font-size: 14px; font-weight: 500; letter-spacing: 0.18em; text-transform: uppercase; box-shadow: 0 8px 32px rgba(239,68,68,0.35); white-space: nowrap;">Open Web App &#8599;</a>
              </div>
              <!-- font-size 0: no stray gap, and the badges stack on a narrow phone -->
              <div style="text-align: center; font-size: 0; margin: 0 0 40px 0;">
                <a href="https://apps.apple.com/app/replab-fitness/id6772774807" style="display: inline-block; margin: 5px; text-decoration: none;"><img src="${IMG}/app-store-badge.png" width="148" height="52" alt="Download on the App Store" style="display: block; border: 0; width: 148px; height: 52px; color: #fff; font-size: 14px;"></a>
                <a href="https://play.google.com/store/apps/details?id=com.replab.fitness" style="display: inline-block; margin: 5px; text-decoration: none;"><img src="${IMG}/google-play-badge.png" width="160" height="52" alt="Get it on Google Play" style="display: block; border: 0; width: 160px; height: 52px; color: #fff; font-size: 14px;"></a>
              </div>

              `;

function update(html) {
  if (!TOP.test(html)) throw new Error('Could not find the top section. Nothing changed.');
  const found = [...html.matchAll(CARD)];
  if (found.length !== 1) throw new Error(`Expected one "Featured workouts are coming soon" card, found ${found.length}. Nothing changed.`);
  console.log('OLD CARD:', found[0][2].trim(), '|', found[0][4].trim(), '|', found[0][7].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
  return html.replace(TOP, () => NEW_TOP).replace(CARD, (_, p1, _eyebrow, p3, _title, p5, space, _body, end) => `${p1}${EYEBROW}${p3}${TITLE}${p5}${space}${BODY}${end}`);
}

const pool = file ? null : (await import('../dbPool.js')).default;
let row;
if (file) {
  row = { subject: 'Welcome to RepLab!', html: fs.readFileSync(file, 'utf8') };
} else {
  const { rows } = await pool.query("SELECT subject, html, updated_at FROM email_templates WHERE name = 'welcome'");
  row = rows[0];
  if (!row) throw new Error('No welcome row in email_templates.');
  console.log('Subject:', row.subject, '| last updated:', row.updated_at);
}

const html = update(row.html);
console.log('NEW CARD:', EYEBROW, '|', TITLE, '|', BODY.replace(/<[^>]+>/g, ''));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'welcome-email-'));
fs.writeFileSync(path.join(dir, 'old.html'), row.html);
fs.writeFileSync(path.join(dir, 'new.html'), html);
console.log('Old and new versions saved in:', dir);

if (to) {
  const { Resend } = await import('resend');
  const config = (await import('../config.js')).default;
  const { data, error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
    from: config.EMAIL_FROM_TRANSACTIONAL, to, subject: row.subject, html,
  });
  if (error) throw new Error(`Send failed: ${JSON.stringify(error)}`);
  console.log(`Sent to ${to}. Message id: ${data?.id}`);
}

if (apply && !file) {
  // Only if nobody edited the email since it was read above.
  const { rowCount } = await pool.query(
    "UPDATE email_templates SET html = $1, updated_at = NOW() WHERE name = 'welcome' AND html = $2", [html, row.html]);
  if (rowCount !== 1) throw new Error('The email changed while this ran. Nothing saved; run it again.');
  console.log('SAVED: new sign-ups get this version.');
} else {
  console.log('Not saved to the database.');
}
process.exit(0);
