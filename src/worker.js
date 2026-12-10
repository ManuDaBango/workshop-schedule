// =====================================================================
// CHANGED FILE: src/worker.js  (step 9: also reads Jobs, for the Long Term Hold list)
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
      // NEW (step 6): THE DOOR LOCK.
      // The address must carry the right key, e.g. /api/schedule?key=abc123
      // searchParams.get("key") reads whatever follows "key=" in the address.
      // We compare it with SCREEN_KEY, a second secret stored next to AIRTABLE_TOKEN.
      // If SCREEN_KEY was never set we ALSO refuse ("fail closed"): forgetting to set
      // the secret must never leave the door open.
      const givenKey = url.searchParams.get("key");
      if (!env.SCREEN_KEY || givenKey !== env.SCREEN_KEY) {
        // 401 is the web's standard code for "who are you? you may not come in".
        return jsonReply({ error: "Access key missing or wrong. Open the page with ?key=YOUR-KEY on the end." }, 401);
      }
      return handleSchedule(env);
    }
    return new Response("Not found", { status: 404 });
  }
};

// CHANGED (step 8): the four constants that used to be typed here (BASE_ID, TABLE_ID, LEAVE_TABLE_ID,
// TASKS_TABLE_ID) are gone. They now live in the "vars" block of wrangler.jsonc and arrive as env.BASE_ID etc.

// NEW (step 5b): a reusable "fetch every row of one table" helper.
// In step 4 this loop lived inside handleSchedule. Now we need it twice (Allocations
// AND Leave), so we move it into its own function. Rule of thumb: when you copy and
// paste the same code a second time, turn it into a function instead.
//
// "tableId" says which table to read. Airtable gives at most 100 rows per request,
// plus a bookmark ("offset") if there are more, so we keep asking until no bookmark remains.
async function fetchAllRecords(baseId, tableId, token) {   // CHANGED (step 8): the base ID is now passed in too
  const rows = [];
  let offset = "";
  do {
    let url = "https://api.airtable.com/v0/" + baseId + "/" + tableId;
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

  // NEW (step 8): the settings must all be present. If one is missing we say WHICH, so a new
  // workshop's setup mistakes are easy to find. A for...of loop checks each name in turn.
  for (const name of ["BASE_ID", "STAFF_TABLE_ID", "ALLOCATIONS_TABLE_ID", "LEAVE_TABLE_ID", "TASKS_TABLE_ID", "JOBS_TABLE_ID"]) {   // CHANGED (step 9): one more required setting
    if (!env[name]) return jsonReply({ error: "Setting " + name + " is missing in wrangler.jsonc." }, 500);
  }

  let allocationRows, leaveRows, taskRows, staffRows, jobRows;
  try {
    // CHANGED (step 8): the same helper, four tables now, with IDs read from the settings.
    allocationRows = await fetchAllRecords(env.BASE_ID, env.ALLOCATIONS_TABLE_ID, token);
    leaveRows      = await fetchAllRecords(env.BASE_ID, env.LEAVE_TABLE_ID, token);
    taskRows       = await fetchAllRecords(env.BASE_ID, env.TASKS_TABLE_ID, token);
    staffRows      = await fetchAllRecords(env.BASE_ID, env.STAFF_TABLE_ID, token);   // NEW (step 8)
    jobRows        = await fetchAllRecords(env.BASE_ID, env.JOBS_TABLE_ID, token);    // NEW (step 9)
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

  // NEW (step 7b): tidy each support task into a simple card for the runners' screen.
  // "|| ..." means "if the left side is empty, use the right side instead".
  const tasks = taskRows.map(function (record) {
    const f = record.fields;
    return {
      text:   f["Task"] || "",
      runner: firstItem(f["Runner name"]),   // lookup field we added to Support tasks
      job:    firstItem(f["Job label"]),     // lookup field we added; empty for jobs-less tasks like "Rearrange back lot"
      status: f["Status"] || "To do",
      date:   f["Date"]                      // plain date text like "2026-12-09"
    };
  });

  // NEW (step 9): THE LONG TERM HOLD LIST: cars that are parked, usually waiting on parts or on the customer.
  // We keep only jobs whose Status is "Parked" and send just the fields the screen shows.
  // Dates stay as plain text like "2026-12-05"; the page works out "days since last contact".
  const parked = jobRows
    .filter(r => r.fields["Status"] === "Parked")
    .map(function (record) {
      const f = record.fields;
      return {
        text:          f["Job"] || "",                         // e.g. "15310 // Mel // A4 // Water pump // parked"
        reason:        f["Parked reason"] || "",
        yard:          f["Yard location"] || "",
        expectedBack:  f["Expected back date"] || "",
        lastContacted: f["Last contacted date"] || "",
        todo:          f["Admin to-do"] || "",                  // a formula in Airtable that says what needs doing
        chasing:       firstItem(f["Chasing name"])            // lookup field we added to Jobs
      };
    });

  // NEW (step 8): WHO GETS A ROW ON THE SCREENS. Instead of a list typed into the page,
  // we take everyone in Staff whose Role is "Technician" and who is Active.
  // filter() keeps the matches, map() keeps just the name, sort() puts them A to Z.
  // "Name" is Staff's main field. An unticked checkbox is simply missing from Airtable's answer,
  // so "f['Active']" is true only when it is ticked.
  const techs = staffRows
    .filter(r => r.fields["Role"] === "Technician" && r.fields["Active"])
    .map(r => r.fields["Name"])
    .sort();

  // NEW (step 8): the settings the PAGE needs, sent along with the data.
  // Number("7") turns text into a number; "|| 7" is the fallback if the setting is missing or not a number.
  const settings = {
    workshopName: env.WORKSHOP_NAME || "Workshop",
    dayStart: Number(env.DAY_START) || 7,
    dayEnd:   Number(env.DAY_END) || 19,
    techs:    techs
  };

  // NEW (step 12): the ID of the code version that is running right now.
  // env.CF_VERSION_METADATA exists on Cloudflare (see wrangler.jsonc). On a laptop it may be missing,
  // so we check it exists first; "" means "no version known" and the page then simply never auto-reloads.
  const version = env.CF_VERSION_METADATA && env.CF_VERSION_METADATA.id ? env.CF_VERSION_METADATA.id : "";

  // CHANGED (step 9): the answer now also carries "parked".
  // CHANGED (step 12): ...and "version".
  return jsonReply({ settings: settings, slices: slices, leave: leave, tasks: tasks, parked: parked, version: version, fetchedAt: new Date().toISOString() }, 200);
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
