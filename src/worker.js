// =====================================================================
// CHANGED FILE: src/worker.js  (step 5b: now also reads the Leave table)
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

const BASE_ID        = "applrSFvpaWNtbLqK";   // Workshop Control Centre (DEMO)
const TABLE_ID       = "tblRbZB4Zcl1IjDfz";   // Allocations
const LEAVE_TABLE_ID = "tblJ0THVjoPvgD5mI";   // NEW (step 5b): Leave

// NEW (step 5b): a reusable "fetch every row of one table" helper.
// In step 4 this loop lived inside handleSchedule. Now we need it twice (Allocations
// AND Leave), so we move it into its own function. Rule of thumb: when you copy and
// paste the same code a second time, turn it into a function instead.
//
// "tableId" says which table to read. Airtable gives at most 100 rows per request,
// plus a bookmark ("offset") if there are more, so we keep asking until no bookmark remains.
async function fetchAllRecords(tableId, token) {
  const rows = [];
  let offset = "";
  do {
    let url = "https://api.airtable.com/v0/" + BASE_ID + "/" + tableId;
    if (offset) url += "?offset=" + offset;

    const response = await fetch(url, { headers: { Authorization: "Bearer " + token } });
    if (!response.ok) {
      // "throw" jumps straight out to the try/catch in handleSchedule, with a message.
      throw new Error("Airtable said no (code " + response.status + ") for table " + tableId);
    }
    const data = await response.json();
    rows.push(...data.records);   // "..." spreads this page's rows onto the end of our list
    offset = data.offset;         // undefined when there are no more pages
  } while (offset);
  return rows;
}

async function handleSchedule(env) {
  const token = env.AIRTABLE_TOKEN;
  if (!token) {
    return jsonReply({ error: "AIRTABLE_TOKEN is not set on the server." }, 500);
  }

  let allocationRows, leaveRows;
  try {
    // CHANGED: two calls to the same helper instead of one hand-written loop.
    allocationRows = await fetchAllRecords(TABLE_ID, token);
    leaveRows      = await fetchAllRecords(LEAVE_TABLE_ID, token);   // NEW
  } catch (err) {
    return jsonReply({ error: err.message }, 502);
  }

  const slices = allocationRows.map(function (record) {
    const f = record.fields;
    return {
      tech:    firstItem(f["Tech name"]),
      text:    firstItem(f["Job label"]),
      status:  firstItem(f["Job status"]),
      overrun: f["Slice type"] === "Overrun",
      start:   f["Start"],
      end:     f["End"]
    };
  });

  // NEW (step 5b): tidy each leave row. Leave dates are plain dates like "2026-12-08"
  // (no time of day), so they stay as text and the page compares them day by day.
  const leave = leaveRows.map(function (record) {
    const f = record.fields;
    return {
      tech:  firstItem(f["Tech name"]),   // the lookup field we added to the Leave table
      type:  f["Type"] || "Leave",
      start: f["Start date"],
      end:   f["End date"]
    };
  });

  // CHANGED: the answer now carries a "leave" list as well as the slices.
  return jsonReply({ slices: slices, leave: leave, fetchedAt: new Date().toISOString() }, 200);
}

function firstItem(list) {
  return list && list.length > 0 ? list[0] : "";
}

function jsonReply(body, status) {
  return new Response(JSON.stringify(body), {
    status: status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}
