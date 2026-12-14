// forms.js (step 23): the bits every form page shares, so each page only holds what is special to it.
// WHY a shared file: three forms need the same "read the office key", "post to the server" and "load the drop-down lists".
// One copy means one place to fix.
const OFFICE_KEY = new URLSearchParams(location.search).get("officekey") || "";

// Today as 2026-12-14 in the browser's own time zone (toISOString would use UTC and be a day off at night in Perth).
function todayText() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

// Sends the form's answers to one of our server doors and returns the answer, or throws an Error with a plain message.
async function postForm(path, data) {
  data.officekey = OFFICE_KEY;
  const reply = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  let out = {};
  try { out = await reply.json(); } catch (e) {}
  if (!reply.ok) throw new Error(out.error || "Something went wrong.");
  return out;
}

// Fetches the lists of jobs, technicians and runners for the drop-downs.
async function loadChoices() {
  const reply = await fetch("/api/choices?officekey=" + encodeURIComponent(OFFICE_KEY));
  const out = await reply.json();
  if (!reply.ok) throw new Error(out.error || "Could not load the lists.");
  return out;
}

// Fills a <select> from a list. "getLabel" says which part of each item to show. The first option is a prompt.
function fillSelect(select, items, getLabel, prompt) {
  select.innerHTML = "";
  const first = document.createElement("option");
  first.value = ""; first.textContent = prompt;
  select.appendChild(first);
  for (const item of items) {
    const o = document.createElement("option");
    o.value = item.id; o.textContent = getLabel(item);
    select.appendChild(o);
  }
}

function showMessage(text, kind) {
  const msg = document.getElementById("msg");
  msg.className = kind || ""; msg.textContent = text;
}

if (!OFFICE_KEY) document.addEventListener("DOMContentLoaded", function () {
  showMessage("Open this page from the office link (it has ?officekey=... on the end).", "bad");
});
