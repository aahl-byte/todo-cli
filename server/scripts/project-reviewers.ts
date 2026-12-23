import { db } from "../lib/db";

const [key, ...handles] = process.argv.slice(2);
if (!key || !handles.length) {
  console.error("usage: npm run project:reviewers -- <key> <handle>... | --none");
  process.exit(2);
}
const reviewers = handles[0] === "--none" ? [] : handles;
const d = await db();
const known = (await d.query("select handle from users where handle = any($1::text[])", [reviewers])).map((u) => u.handle);
const unknown = reviewers.filter((h) => !known.includes(h));
if (unknown.length) {
  console.error(`no such user: ${unknown.join(", ")}`);
  process.exit(1);
}
const rows = await d.query("update projects set reviewers = $2 where key = $1 returning key", [key, reviewers]);
if (!rows.length) {
  console.error(`no such project: ${key}`);
  process.exit(1);
}
console.log(`${key}: ${reviewers.join(", ") || "no reviewers"}`);
await d.close?.();
process.exit(0);
