// =====================================================================
// NEW FILE: a Cloudflare Pages Function.
//
// This code does NOT run in the browser. It runs on Cloudflare's servers.
// Because the file lives at  functions/api/schedule.js
// Cloudflare automatically answers the web address  /api/schedule  with it.
//
// The browser asks:   "GET /api/schedule"
// This function:      reads the secret token, asks Airtable, tidies the answer,
//                     and sends back ONLY what the screen needs.
// The token never leaves Cloudflare, so nobody can see it in their browser.
// =====================================================================

const BASE_ID  = "applrSFvpaWNtbLqK";   // Workshop Control Centre (DEMO)
const TABLE_ID = "tblRbZB4Zcl1IjDfz";   // Allocations

// "export" lets Cloudflare find this function.
// "onRequestGet" is a special name: Cloudflare runs it whenever someone GETs /api/schedule.
// "context" is a parcel Cloudflare hands us. context.env holds the secret settings
// we type into the Cloudflare dashboard (or into the .dev.vars file when testing at home).
export async function onRequestGet(context) {
  const token = context.env.AIRTABLE_TOKEN;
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
