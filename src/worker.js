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

    // NEW (step 15): THE SECOND DOOR, for ONE booking's private details (customer mobile and so on).
    // Analogy: /api/schedule is the shop window (safe for customers to see). /api/booking is the counter
    // in the back office, and it has its OWN key (OFFICE_KEY) that the floor TV does not carry.
    if (url.pathname === "/api/booking") {
      return handleBooking(env, url);
    }
    // NEW (step 20): THE THIRD DOOR, for CREATING a booking from our own branded form page (public/book.html).
    // POST means "here is something to store" (the other two doors are GET: "give me something").
    if (url.pathname === "/api/book" && request.method === "POST") {
      return handleNewBooking(env, request);
    }
    // NEW (step 23): the lists the Allocate and Runner-task forms pick from, and the two forms' save doors.
    if (url.pathname === "/api/choices" && request.method === "GET") return handleChoices(env, url);
    if (url.pathname === "/api/allocate" && request.method === "POST") return handleAllocate(env, request);
    if (url.pathname === "/api/task" && request.method === "POST") return handleNewTask(env, request);
    return new Response("Not found", { status: 404 });
  }
};

// ---------- NEW (step 20): CREATING A BOOKING ----------
// WHY field IDs (fldXXXX) and not names: a name can be reworded in Airtable one day and silently break the form.
// An ID never changes. Each line says: our form's word = Airtable's field.
// These are the same fields the Airtable "New booking" form fills, so the existing automations (link customer,
// link vehicle, calendar title) run exactly as before.
const BOOKING_FIELDS = {
  mobile:  "fldKxHbjg7jRKajmi",
  first:   "fldqll0a4cS8C0YZB",
  middle:  "fldc8WcowF7UcKkGQ",
  last:    "fldhrogb71rINRgFB",
  company: "fld01NnTx4KXY7c0P",
  email:   "fld5OzNA7ij3ql6fU",
  rego:    "flde4NkzU4LIeTpmA",
  make:    "fldN18cGZX1TvKyy4",
  model:   "fldzgtcBd7z4geeWL",
  work:    "fldOyzxnK0j6nIHeZ",
  hours:   "fldnhBZ4Ba4tHBl4X",
  date:    "fld3LMz33pOJig6ju",
  status:  "fldv1EmuxlQKuGiH3"
};

async function handleNewBooking(env, request) {
  // Lock 1: the office key (same one as the booking-details door). Fail closed if it was never set.
  let body;
  try { body = await request.json(); } catch (e) { return jsonReply({ error: "That did not look like a booking." }, 400); }
  if (!env.OFFICE_KEY || body.officekey !== env.OFFICE_KEY) {
    return jsonReply({ error: "This form needs the office link (with the office key on the end)." }, 401);
  }
  // Lock 2: a "honeypot". The page has a hidden box that real people never see or fill. Robots fill every box.
  // If it has anything in it we pretend all went well and store nothing.
  if (body.website) return jsonReply({ ok: true }, 200);

  // The write uses its OWN token, separate from the read-only one, so the screens can never change data.
  const token = env.AIRTABLE_WRITE_TOKEN;
  if (!token) return jsonReply({ error: "AIRTABLE_WRITE_TOKEN is not set on the server yet." }, 500);

  // Check the required answers again here. The page checks too, but the server must never trust the page.
  const text = function (v) { return (v == null ? "" : String(v)).trim(); };
  const need = ["mobile", "rego", "make", "model", "work", "date"];
  for (const k of need) {
    if (!text(body[k])) return jsonReply({ error: "Please fill in: " + k + "." }, 400);
  }
  const hours = Number(body.hours);
  if (!(hours > 0 && hours <= 100)) return jsonReply({ error: "Estimated hours must be a number above 0." }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text(body.date))) return jsonReply({ error: "Booked date looks wrong." }, 400);

  const fields = {};
  fields[BOOKING_FIELDS.mobile] = text(body.mobile);
  fields[BOOKING_FIELDS.rego]   = text(body.rego).toUpperCase();
  fields[BOOKING_FIELDS.make]   = text(body.make);
  fields[BOOKING_FIELDS.model]  = text(body.model);
  fields[BOOKING_FIELDS.work]   = text(body.work);
  fields[BOOKING_FIELDS.hours]  = hours;
  fields[BOOKING_FIELDS.date]   = text(body.date);
  fields[BOOKING_FIELDS.status] = "Booked";
  // Optional answers are only sent when filled in, so we never overwrite with blanks.
  for (const k of ["first", "middle", "last", "company", "email"]) {
    if (text(body[k])) fields[BOOKING_FIELDS[k]] = text(body[k]);
  }

  const reply = await fetch("https://api.airtable.com/v0/" + env.BASE_ID + "/" + env.JOBS_TABLE_ID, {
    method: "POST",
    headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ fields: fields })
  });
  if (!reply.ok) {
    // Show Airtable's reason to the person (e.g. an email that is not an email), but never the token.
    let why = "Airtable would not save it.";
    try { const e = await reply.json(); if (e.error && e.error.message) why = e.error.message; } catch (e) {}
    return jsonReply({ error: why }, 502);
  }
  return jsonReply({ ok: true }, 200);
}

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
      id:      record.id,                        // NEW (step 15): lets the page ask for this slice's details when clicked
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
      date:   f["Date"],                     // plain date text like "2026-12-09"
      notes:  f["Notes"] || ""               // NEW (step 18): extra detail shown when a runner task is tapped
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

  // NEW (step 16): JOBS WAITING TO BE ALLOCATED. The same rule as the "To allocate" page in Airtable:
  // a job that is Booked or Arrived and has NO time slice yet (its "Allocations" link list is empty).
  // Oldest booking first. These have no date or technician, so they appear on no day of the schedule;
  // the office screen shows them as one strip instead. Only the job label is sent (no phone numbers).
  const unallocated = jobRows
    .filter(function (r) {
      const f = r.fields;
      const hasSlice = f["Allocations"] && f["Allocations"].length > 0;
      return !hasSlice && f["Job"] && (f["Status"] === "Booked" || f["Status"] === "Arrived");
    })
    .sort((a, b) => (a.fields["Booked date"] || "9999").localeCompare(b.fields["Booked date"] || "9999"))
    .map(function (r) {
      const f = r.fields;
      return { text: f["Job"], booked: f["Booked date"] || "", status: f["Status"], estHours: f["Est hours"] || "" };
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
    allocateUrl: env.ALLOCATE_URL || "",     // NEW (step 16): where the "Open the Allocate form" button goes
    techs:    techs
  };

  // NEW (step 12): the ID of the code version that is running right now.
  // env.CF_VERSION_METADATA exists on Cloudflare (see wrangler.jsonc). On a laptop it may be missing,
  // so we check it exists first; "" means "no version known" and the page then simply never auto-reloads.
  const version = env.CF_VERSION_METADATA && env.CF_VERSION_METADATA.id ? env.CF_VERSION_METADATA.id : "";

  // CHANGED (step 9): the answer now also carries "parked".
  // CHANGED (step 12): ...and "version".
  return jsonReply({ settings: settings, slices: slices, leave: leave, tasks: tasks, parked: parked, unallocated: unallocated, version: version, fetchedAt: new Date().toISOString() }, 200);
}

// NEW (step 15): read ONE record by its ID (fetchAllRecords reads a whole table; this reads a single row).
// A 404 here means "no such record", anything else not-ok is some other Airtable problem.
async function fetchOne(baseId, tableId, recordId, token) {
  const response = await fetch("https://api.airtable.com/v0/" + baseId + "/" + tableId + "/" + recordId,
    { headers: { Authorization: "Bearer " + token } });
  if (!response.ok) throw new Error("Airtable said no (code " + response.status + ") for table " + tableId);
  return response.json();
}

// NEW (step 15): the web address that opens a record in Airtable itself.
function airtableUrl(env, tableId, recordId) {
  return "https://airtable.com/" + env.BASE_ID + "/" + tableId + "/" + recordId;
}

// NEW (step 15): THE BOOKING DETAILS. The page sends the ID of a clicked time slice; we follow the links:
//   slice (Allocations)  ->  its Job  ->  that Job's Customer and Vehicle
// and send back ONE tidy card of facts. Beginner note: a "link" field in Airtable arrives here as a list of
// record IDs, which is why we use firstItem() and then fetch that record.
async function handleBooking(env, url) {
  // Lock 1: the office key. "Fail closed": if OFFICE_KEY was never set, nobody gets in.
  const givenKey = url.searchParams.get("officekey");
  if (!env.OFFICE_KEY || givenKey !== env.OFFICE_KEY) {
    return jsonReply({ error: "Office key missing or wrong. This box is only for the office screen." }, 401);
  }
  const token = env.AIRTABLE_TOKEN;
  if (!token) return jsonReply({ error: "AIRTABLE_TOKEN is not set on the server." }, 500);
  for (const name of ["BASE_ID", "ALLOCATIONS_TABLE_ID", "JOBS_TABLE_ID", "CUSTOMERS_TABLE_ID", "VEHICLES_TABLE_ID"]) {
    if (!env[name]) return jsonReply({ error: "Setting " + name + " is missing in wrangler.jsonc." }, 500);
  }

  // Lock 2: the ID must LOOK like an Airtable record ID ("rec" + 14 letters/digits). This stops anyone
  // sneaking odd characters into the address we build for Airtable. It is read from the Allocations table only.
  const id = url.searchParams.get("id") || "";
  if (!/^rec[A-Za-z0-9]{14}$/.test(id)) return jsonReply({ error: "That is not a valid booking id." }, 400);

  try {
    const slice = await fetchOne(env.BASE_ID, env.ALLOCATIONS_TABLE_ID, id, token);
    const sf = slice.fields;
    const jobId = firstItem(sf["Job"]);
    const job = jobId ? await fetchOne(env.BASE_ID, env.JOBS_TABLE_ID, jobId, token) : null;
    const jf = job ? job.fields : {};

    // CHANGED (step 15b): HOW WE FIND THE CUSTOMER. Two routes, tried in this order:
    //   1. the Job's own Customer link (filled in by the booking form's automation), else
    //   2. the Vehicle's Customer link (a car belongs to a customer: Job -> Vehicle -> Customer).
    // Route 2 is what finds the customer for older jobs, and for jobs whose customers come from an imported
    // customer list, where the car (rego) is linked to its owner but nobody has linked each job to the customer.
    // So the vehicle is fetched FIRST, because we may need it to find the customer.
    const vehicleId = firstItem(jf["Vehicle"]);
    const vehicle = vehicleId ? await fetchOne(env.BASE_ID, env.VEHICLES_TABLE_ID, vehicleId, token) : null;
    const vf = vehicle ? vehicle.fields : {};
    const customerId = firstItem(jf["Customer"]) || firstItem(vf["Customer"]);
    const customer = customerId ? await fetchOne(env.BASE_ID, env.CUSTOMERS_TABLE_ID, customerId, token) : null;
    const cf = customer ? customer.fields : {};

    // A booking made with the booking form has the customer's details typed on the Job itself; older ones
    // live in the Customers and Vehicles tables. "a || b" = use a, and if it is empty use b.
    const typedName = [jf["Customer first name"], jf["Customer last name"]].filter(Boolean).join(" ");

    return jsonReply({
      customer: {
        name:    cf["Name"] || typedName,
        company: cf["Company"] || jf["Company (optional)"] || "",
        mobile:  cf["Mobile"] || jf["Customer mobile"] || "",
        email:   cf["Email"] || jf["Customer email"] || "",
        vip:     !!cf["VIP"],
        notes:   cf["Notes"] || ""
      },
      vehicle: {
        rego:  jf["Rego"]  || vf["Rego"]  || "",
        make:  jf["Make"]  || vf["Make"]  || "",
        model: jf["Model"] || vf["Model"] || "",
        year:  vf["Year"]  || "",
        notes: vf["Notes"] || ""
      },
      job: {
        number:   jf["Job card no"] || "",
        work:     jf["Work required"] || "",
        status:   jf["Status"] || "",
        type:     jf["Job type"] || "",
        estHours: jf["Est hours"] || "",
        yard:     jf["Yard location"] || "",
        todo:     jf["Admin to-do"] || ""
      },
      slice: {
        tech:  firstItem(sf["Tech name"]),
        start: sf["Start"] || "",
        end:   sf["End"] || "",
        hours: sf["Hours"] || ""
      },
      link: jobId ? airtableUrl(env, env.JOBS_TABLE_ID, jobId) : airtableUrl(env, env.ALLOCATIONS_TABLE_ID, id)
    }, 200);
  } catch (err) {
    return jsonReply({ error: err.message }, 502);
  }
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


// ---------- NEW (step 23): THE ALLOCATE FORM AND THE RUNNER-TASK FORM ----------
// WHY a "choices" door: these two forms must LINK to existing records (which job, which technician, which runner).
// A person cannot type a record ID, so the page asks this door for the lists and shows names in drop-downs.
// Analogy: the form is a waiter's order pad; /api/choices is the menu it reads from.
const ALLOCATION_FIELDS = { job: "fldxfDfq7tZdi4hRE", tech: "fldAwFTeB0wtdVR4S", start: "fldgB2ngmiRNvSDQO", end: "fld03rbDE77Ck0lX9", sliceType: "fldjC0hAqtN0SWP8O" };
const TASK_FIELDS = { text: "fldwlYb5JQFhi6DA9", runner: "fldrmsblOLccA4Fc6", job: "fldFqIb8tUXfWkRoe", notes: "fldqMS0Gzewpst19A", status: "fldPE3O3EthzsaivG", date: "fldh8DM8zaZurQg3Y" };
const RECORD_ID = /^rec[A-Za-z0-9]{14}$/;   // what a real Airtable record ID looks like; anything else is refused

// The same two locks as the booking door, in one place: the office key, then the write token.
// Returns an error reply if a lock fails, or null when everything is fine.
function officeLock(env, key) {
  if (!env.OFFICE_KEY || key !== env.OFFICE_KEY) return jsonReply({ error: "This form needs the office link (with the office key on the end)." }, 401);
  return null;
}

async function handleChoices(env, url) {
  const locked = officeLock(env, url.searchParams.get("officekey"));
  if (locked) return locked;
  if (!env.AIRTABLE_TOKEN) return jsonReply({ error: "AIRTABLE_TOKEN is not set on the server." }, 500);
  try {
    const staff = await fetchAllRecords(env.BASE_ID, env.STAFF_TABLE_ID, env.AIRTABLE_TOKEN);
    const jobs  = await fetchAllRecords(env.BASE_ID, env.JOBS_TABLE_ID, env.AIRTABLE_TOKEN);
    const named = function (role) {
      return staff.filter(r => r.fields["Role"] === role && r.fields["Active"])
                  .map(r => ({ id: r.id, name: r.fields["Name"] || "" })).sort((a, b) => a.name.localeCompare(b.name));
    };
    // Open jobs only: anything already collected is finished, so it is not offered. Newest booking first.
    const open = jobs.filter(r => r.fields["Job"] && !String(r.fields["Status"] || "").startsWith("Collected"))
      .sort((a, b) => String(b.fields["Booked date"] || "").localeCompare(String(a.fields["Booked date"] || "")))
      .map(r => ({ id: r.id, label: r.fields["Job"] }));
    return jsonReply({ techs: named("Technician"), runners: named("Support"), jobs: open }, 200);
  } catch (e) {
    return jsonReply({ error: "Could not load the lists: " + e.message }, 502);
  }
}

// Turns a local clock time ("2026-12-14", "08:30") in the workshop's time zone into the exact moment Airtable wants.
// WHY: Airtable stores date-times as universal time. 8:30 in Perth is 00:30 universal. We ask the built-in Intl tool
// for the zone's offset on that day (so daylight saving in other states is handled too) and attach it.
function localToIso(dateText, timeText, zone) {
  const guess = new Date(dateText + "T" + timeText + ":00Z");              // pretend it is universal time first
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(guess);
  const name = (parts.find(p => p.type === "timeZoneName") || {}).value || "GMT";   // e.g. "GMT+08:00"
  const offset = name === "GMT" ? "+00:00" : name.replace("GMT", "");
  return dateText + "T" + timeText + ":00" + offset;
}

async function createRecord(env, tableId, fields) {
  const reply = await fetch("https://api.airtable.com/v0/" + env.BASE_ID + "/" + tableId, {
    method: "POST",
    headers: { "Authorization": "Bearer " + env.AIRTABLE_WRITE_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ fields: fields })
  });
  if (reply.ok) return jsonReply({ ok: true }, 200);
  let why = "Airtable would not save it.";
  try { const e = await reply.json(); if (e.error && e.error.message) why = e.error.message; } catch (e) {}
  return jsonReply({ error: why }, 502);
}

async function handleAllocate(env, request) {
  let body;
  try { body = await request.json(); } catch (e) { return jsonReply({ error: "That did not look like a request." }, 400); }
  const locked = officeLock(env, body.officekey);
  if (locked) return locked;
  if (body.website) return jsonReply({ ok: true }, 200);                  // honeypot, as on the booking form
  if (!env.AIRTABLE_WRITE_TOKEN) return jsonReply({ error: "AIRTABLE_WRITE_TOKEN is not set on the server yet." }, 500);
  if (!RECORD_ID.test(body.job || "")) return jsonReply({ error: "Please pick a job." }, 400);
  if (!RECORD_ID.test(body.tech || "")) return jsonReply({ error: "Please pick a technician." }, 400);
  const timeOk = /^\d{2}:\d{2}$/;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || "") || !timeOk.test(body.start || "") || !timeOk.test(body.end || "")) {
    return jsonReply({ error: "Please give the date, start time and end time." }, 400);
  }
  if (body.end <= body.start) return jsonReply({ error: "The end time must be after the start time (same day)." }, 400);
  const zone = env.WORKSHOP_TZ || "Australia/Perth";
  const fields = {};
  fields[ALLOCATION_FIELDS.job]       = [body.job];       // a link field takes a LIST of record IDs
  fields[ALLOCATION_FIELDS.tech]      = [body.tech];
  fields[ALLOCATION_FIELDS.start]     = localToIso(body.date, body.start, zone);
  fields[ALLOCATION_FIELDS.end]       = localToIso(body.date, body.end, zone);
  fields[ALLOCATION_FIELDS.sliceType] = body.sliceType === "Overrun" ? "Overrun" : "Planned";
  return createRecord(env, env.ALLOCATIONS_TABLE_ID, fields);
}

async function handleNewTask(env, request) {
  let body;
  try { body = await request.json(); } catch (e) { return jsonReply({ error: "That did not look like a request." }, 400); }
  const locked = officeLock(env, body.officekey);
  if (locked) return locked;
  if (body.website) return jsonReply({ ok: true }, 200);
  if (!env.AIRTABLE_WRITE_TOKEN) return jsonReply({ error: "AIRTABLE_WRITE_TOKEN is not set on the server yet." }, 500);
  const text = String(body.text || "").trim();
  if (!text) return jsonReply({ error: "Please say what needs doing." }, 400);
  if (!RECORD_ID.test(body.runner || "")) return jsonReply({ error: "Please pick a runner." }, 400);
  if (body.job && !RECORD_ID.test(body.job)) return jsonReply({ error: "That job does not look right." }, 400);
  if (body.date && !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) return jsonReply({ error: "The date looks wrong." }, 400);
  const fields = {};
  fields[TASK_FIELDS.text]   = text;
  fields[TASK_FIELDS.runner] = [body.runner];
  fields[TASK_FIELDS.status] = "To do";
  if (body.job)   fields[TASK_FIELDS.job]   = [body.job];
  if (body.date)  fields[TASK_FIELDS.date]  = body.date;
  if (String(body.notes || "").trim()) fields[TASK_FIELDS.notes] = String(body.notes).trim();
  return createRecord(env, env.TASKS_TABLE_ID, fields);
}
