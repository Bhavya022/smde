# Code Review: feat: add document extraction endpoint

**Reviewer:** Bhavya Khatri  
**PR Author:** (Junior Engineer)  
**Files reviewed:** `src/routes/extract.ts`

---

## Summary

Good first pass on getting the core extraction loop working — the basic structure (file → base64 → LLM → return JSON) is correct, and I can see you've thought about persistence ("save files so we don't lose them"). That intent is right. The implementation has several issues that would block this from being merged, and a few that would be serious production incidents if they shipped. Let me walk through them specifically so the path forward is clear.

**Merge status: Request changes.** None of the issues below are fundamental misunderstandings — they are solvable. Let's fix them together.

---

## Line-by-Line Comments

### Line 7 — Hardcoded API key

```typescript
const client = new Anthropic({ apiKey: 'sk-ant-REDACTED' });
```

**This must not be committed.** Even though the value says `REDACTED`, the pattern of hardcoding credentials in source files is the problem — someone else on the team will copy this pattern with a real key. API keys in source control get leaked through GitHub history, CI logs, and forks. The key has likely already been rotated by Anthropic's automated credential scanner.

Fix:
```typescript
const client = new Anthropic({ apiKey: process.env.LLM_API_KEY! });
```

And add validation at startup so the app fails fast rather than silently sending requests with an empty key:
```typescript
if (!process.env.LLM_API_KEY) {
  throw new Error('LLM_API_KEY environment variable is required');
}
```

This is a team habit, not just a rule. The reason is that once a key ships to production via environment injection, rotating it is a 5-minute ops task. Once it ships in source control, you can never fully trust it again.

---

### Lines 23–25 — Permanent file storage of PII without consent

```typescript
// Save file to disk permanently for reference
const savedPath = path.join('./uploads', file.originalname);
fs.copyFileSync(file.path, savedPath);
```

**Three separate problems here:**

1. **PII storage without policy.** Maritime documents contain passports, medical results, and personal health data. Permanently writing them to disk with no encryption, no access controls, and no retention policy is a privacy violation under GDPR and most maritime flag state regulations. A breach here has real legal consequences.

2. **`file.originalname` is user-controlled input.** A user could upload a file named `../../etc/cron.d/evil` and potentially overwrite system files. Never use `file.originalname` as a filesystem path without sanitization.

3. **The intent is right, the mechanism is wrong.** You want documents to not be lost. Agreed. The right approach is to store the extracted *result* in a database, not the raw file. If raw file retention is genuinely required (e.g. for audit), it should go to encrypted object storage (S3, GCS) with a defined retention window, not flat disk in the app directory.

For now, delete the copy after extraction:
```typescript
fs.unlinkSync(file.path); // clean up temp file
```

---

### Lines 29–52 — LLM call with no timeout

```typescript
const response = await client.messages.create({ ... });
```

If the Anthropic API is slow or unresponsive, this `await` will hang indefinitely. In production, one slow request will exhaust your server's connection pool. Fix with `Promise.race`:

```typescript
const response = await Promise.race([
  client.messages.create({ ... }),
  new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('LLM_TIMEOUT')), 30_000)
  ),
]);
```

This is especially important on an async endpoint — a hung job ties up a queue worker slot for the entire timeout window.

---

### Line 31 — Model choice: `claude-opus-4-6`

```typescript
model: 'claude-opus-4-6',
```

Opus is Anthropic's most expensive model — roughly 15x the cost of Haiku per token. For structured extraction tasks with a precise prompt, Haiku delivers equivalent accuracy at a fraction of the cost. Opus is appropriate for open-ended reasoning, complex synthesis, or tasks where quality is the only variable. Document extraction is not one of those tasks.

Recommendation: Use `claude-haiku-4-5-20251001` and make the model configurable via `LLM_MODEL` environment variable. Test Opus specifically against cases where Haiku gives `LOW` confidence, not as the default.

---

### Lines 40–43 — Prompt is too broad

```typescript
text: 'Extract all information from this maritime document and return as JSON.',
```

This prompt will produce inconsistent, hallucinated results. "All information" is undefined — the LLM will invent fields. "Return as JSON" gives no schema — the structure will differ for every document type, making downstream parsing impossible.

A structured extraction prompt must specify: document type taxonomy (so the LLM classifies consistently), the exact JSON schema to return, what to do when a field is absent (return `null`, not omit the key), and confidence levels. See the `MARITIME_EXTRACTION_PROMPT` constant in `src/prompts/index.ts` for the prompt you should be using.

---

### Line 55 — No JSON parse error handling

```typescript
const result = JSON.parse(response.content[0].text);
```

LLMs do not always return valid JSON. Common failure modes:
- Response wrapped in markdown: ` ```json\n{...}\n``` `
- Explanatory text before the object: `"Here is the extracted data: {...}"`
- Truncated response if the document is large

`JSON.parse` on any of these throws synchronously, which your `catch` block handles — but with a generic 500 and no record of what happened. You need:
1. A JSON extraction function that strips code fences and finds the outermost `{…}` by bracket scanning
2. A repair prompt as a fallback (text-only — don't re-send the image)
3. A database record of the raw LLM response whether the parse succeeded or failed

The rule here: **never silently discard an LLM response.** Even a failed extraction must be stored so it can be reviewed and the prompt improved.

---

### Lines 57–59 — Global in-memory state

```typescript
global.extractions = global.extractions || [];
global.extractions.push(result);
```

**Teaching moment — this is the most instructive problem in the PR.**

This will fail in three ways you won't see in local testing:

1. **Restarts wipe everything.** Every deploy, every crash, every PM2 restart empties the array. Users lose their data silently.
2. **Horizontal scaling breaks it.** If you run two instances of this service (load balanced), each has its own `global` object. A request that extracts a document on instance A is invisible to instance B's in-memory store. This is not a theoretical concern — it is the first thing that happens when you add a second container.
3. **Memory leak.** This array grows without bound. At 1,000 documents it's negligible. At 100,000 it becomes a problem.

The fix is a database. This is what databases exist for — durable, concurrent, shared state. Even SQLite would be correct here. PostgreSQL is what we use.

The broader principle: if a service loses data on restart, it is not a backend service. It's a script.

---

### Lines 61–64 — Error swallowing

```typescript
} catch (error) {
  console.log('Error:', error);
  res.status(500).json({ error: 'Something went wrong' });
}
```

Two issues:
1. `console.log` for errors should be `console.error` — this is a minor but real distinction that affects log aggregation tools that filter by severity.
2. "Something went wrong" is not an error message. The caller (and the on-call engineer at 3 AM) needs to know what actually failed. Use typed error codes. The spec defines these: `LLM_JSON_PARSE_FAIL`, `LLM_TIMEOUT`, `INTERNAL_ERROR`, etc.

Also: the catch block does not store the failed attempt in the database. This means if a document consistently fails to parse, there is no way to investigate why — the raw LLM response is gone.

---

## One Thing I'd Want You to Remember

The most important habit to build from this PR is: **never commit credentials, and never use `console.log` as your error strategy.**

On credentials: the cost of a leak (rotated key, potential unauthorized charges, possible breach notification) is always higher than the 30 seconds it takes to use an environment variable. Add a pre-commit hook that blocks `.env` and any `sk-` or `AKIA` pattern from shipping. The team should set this up together.

On errors: a backend service's job is to make the invisible visible. When something goes wrong, the database record, the log, and the error response should all tell the same complete story. "Something went wrong" tells no story at all.

---

## What's Working

- The file → base64 → LLM loop is structurally sound. This is the right approach.
- The response is returned immediately, which is correct for sync mode.
- You identified that persistence is important (even if the mechanism needs work).
- The PR is focused and small — easy to review. Keep PRs this size.

Happy to pair on the database schema and JSON parsing logic when you're ready to refactor. This is genuinely good groundwork.
