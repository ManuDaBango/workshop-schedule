// =====================================================================
// CHANGED FILE: src/worker.js  (replaces functions/api/schedule.js)
//
// WHY THE CHANGE: Cloudflare now builds this project as a "Worker".
// A Worker is one small program with ONE front door, a function called "fetch".
// Every web request to your site arrives at that door. The old "functions"
// folder trick only works on the older "Pages" product, so we write the door ourselves.
//
// Analogy: the site is a shop. Files in /public (index.html) are items on the shelves,
// which Cloudflare hands out by itself. A request for /api/schedule is not on
// any shelf, so Cloudflare sends it to this worker, the shop assistant, who
// phones Airtable (using the secret key) and brings back the answer.
// =====================================================================

export default {
  // Cloudflare calls this for every request that is NOT a ready-made file in /public.
  // request = what the browser asked for.  env = our secret settings.
  async fetch(request, env) {
    const url = new URL(request.url);          // splits the address into parts

    if (url.pathname === "/api/schedule") {    // pathname is the part after the domain
      return handleSchedule(env);
    }
    return new Response("Not found", { status: 404 });
  }
};

const BASE_ID  = "applrSFvpaWNtbLqK";   // Workshop Control Centre (DEMO)
const TABLE_ID = "tblRbZB4Zcl1IjDfz";   // Allocations

// CHANGED: this used to be "onRequestGet(context)" (a Pages Function).
// It is now an ordinary function called handleSchedule(env). The front door
// (the "fetch" function at the top of this file) calls it.
// "env" holds our secret settings, e.g. env.AIRTABLE_TOKEN.
async function handleSchedule(env) {
  const token = env.AIRTABLE_TOKEN;   // CHANGED: was context.env.AIRTABLE_TOKEN
  if (!token) {
    return jsonReply({ error: "AIRTABLE_TOKEN is not set on the server." }, 500);
  }

  // MOVED HERE FROM THE PAGE: asking Airtable for the rows.
  // Airtable sends at most 100 rows per request. If there are more, it includes an
  // "offset" (a bookmark). We keep asking, passing the bookmark, until there is none.
  let rows = [];
  let offset = "";
  // try/catch: if the internet call fails completely (Airtable down, no network),
  // send back a friendly error instead of crashing.
  try {
    do {
      let url = "https://api.airtable.com/v0/" + BASE_ID + "/" + TABLE_ID;
      if (offset) url += "?offset=" + offset;   // "?" adds extra details to a web address

      const response = await fetch(url, { headers: { Authorization: "Bearer " + token } });
      if (!response.ok) {
        return jsonReply({ error: "Airtable said no (code " + response.status + ")." }, 502);
      }
      const data = await response.json();

      // "..." spreads a list out, so this adds this page's rows onto the end of our list.
      rows.push(...data.records);
      offset = data.offset;          // undefined when there are no more pages
    } while (offset);                // repeat while there is still a bookmark
  } catch (err) {
    return jsonReply({ error: "Could not reach Airtable: " + err.message }, 502);
  }

  // MOVED HERE FROM THE PAGE: turning each Airtable row into a simple job card.
  // Bonus: fields the screen doesn't need (phone numbers, notes...) never leave the server.
  const slices = rows.map(function (record) {
    const f = record.fields;
    return {
      tech:    firstItem(f["Tech name"]),
      text:    firstItem(f["Job label"]),
      status:  firstItem(f["Job status"]),
      overrun: f["Slice type"] === "Overrun",
      start:   f["Start"],     // left as text like "2026-12-01T00:00:00.000Z"; the page turns it into a Date
      end:     f["End"]
    };
  });

  return jsonReply({ slices: slices, fetchedAt: new Date().toISOString() }, 200);
}

// Lookup fields come back as lists like ["Tech A"]. We only ever need the first item.
function firstItem(list) {
  return list && list.length > 0 ? list[0] : "";
}

// A small helper to send an answer back to the browser in JSON format.
// "status" is the HTTP code: 200 = OK, 500 = our server's fault, 502 = Airtable's fault.
function jsonReply(body, status) {
  return new Response(JSON.stringify(body), {
    status: status,
    headers: {
      "Content-Type": "application/json",   // tells the browser "this is JSON data"
      "Cache-Control": "no-store"           // always fetch fresh data, never a saved copy
    }
  });
}
