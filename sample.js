import { addDays } from './dates.js';
import { parseTracker, saveTracker } from './importers.js';

/** Made-up businesses with problems planted for the agent to find. */
export function loadSample(db, ws, today) {
  const d = n => addDays(today, n);
  const q = v => `"${v.replaceAll('"', '""')}"`;
  const rows = [
    ['S1', 'Cedar Roofing (sample)', 'Publish storm damage landing page', 'Sam', 'In progress', d(-3), d(-4), 'Landing page for storm damage repairs with a call button, a quote form and 3 job photos', ''],
    ['S2', 'Cedar Roofing (sample)', 'Reply to new Google reviews', 'Mia', 'Done', d(-1), d(-1), 'Reply to all 6 new reviews, including the 2-star one', 'Replied to 5 reviews. Left the 2-star review for later.'],
    ['S3', 'Cedar Roofing (sample)', 'January blog post', 'Sam', 'Not started', d(12), d(-1), '900-word post on winter roof checks', ''],
    ['S4', 'Bright Plumbing (sample)', 'Fix wrong phone number on Google profile', 'Mia', 'Waiting on client', d(4), d(-8), 'Change the listed number to the new office line', ''],
    ['S5', 'Bright Plumbing (sample)', 'Weekly ranking report', 'Mia', 'In progress', d(0), d(-1), 'Report on the 10 agreed keywords with last week for comparison', ''],
    ['S6', 'Comfort HVAC (sample)', 'Set up call tracking', 'Sam', 'Done', d(-2), d(-2), 'Call tracking number on the website and in Google Ads, tested with a real call', ''],
  ];
  const csv = 'ID,Client,Task,Assignee,Status,Due,Updated,Requested,Delivered\n' + rows.map(r => r.map(q).join(',')).join('\n');
  saveTracker(db, ws, parseTracker(csv, 'mdy'), today);
  const add = (client, kind, title, sender, fromClient, date, body) => db.run('insert into messages(ws,client_id,kind,title,sender,from_client,date,body) values(?,(select id from clients where ws=? and name=?),?,?,?,?,?,?)', ws, ws, client, kind, title, sender, fromClient, date, body);
  add('Cedar Roofing (sample)', 'email', 'Storm page?', 'Dana (Cedar Roofing)', 1, d(-2), 'Hi, another storm is forecast for the weekend. Is the storm damage page live yet? Please also add that we now offer free roof inspections until the end of the month.');
  add('Bright Plumbing (sample)', 'email', 'New office number', 'Agency', 0, d(-9), 'Hi Lee, could you send us the new office number so we can update your Google profile?');
  add('Bright Plumbing (sample)', 'email', 'Re: New office number', 'Lee (Bright Plumbing)', 1, d(-1), 'Sorry for the delay. The new office line is 555-0142. Please keep the emergency number as it is.');
  add('Comfort HVAC (sample)', 'meeting', 'Monthly call', 'Meeting notes', 0, d(-1), 'Priya (Comfort HVAC): We are booked out on installs, so please pause the installation ads and push maintenance plans instead.\nAgency: Understood. We will send you two draft maintenance ads by tomorrow.\nPriya: Great. The spring budget can wait until our next call.');
  db.run("update clients set notes='Dana approves all page text before it goes live.' where ws=? and name='Cedar Roofing (sample)'", ws);
}
