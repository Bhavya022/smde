# Code Review: Junior Engineer's Document Extraction PR

## Overall Assessment

This PR demonstrates good understanding of the core extraction flow but has several critical security, reliability, and architectural issues that would prevent production deployment. The implementation shows promise in basic functionality but needs significant hardening before merging. I'd recommend a full rewrite focusing on the security and reliability concerns rather than incremental fixes.

## Specific Issues

### 🔴 Critical Security Issues

**Hardcoded API Key**
```tsx
const client = new Anthropic({ apiKey: 'sk-ant-REDACTED' });
```
**Issue:** API keys should never be committed to source control, even if "redacted". This creates a security vulnerability and makes the code non-functional.
**Fix:** Use environment variables with proper validation. Add `.env.example` to repository.

**PII Storage Without Consent**
```tsx
// Save file to disk permanently for reference
const savedPath = path.join('./uploads', file.originalname);
fs.copyFileSync(file.path, savedPath);
```
**Issue:** Maritime documents contain sensitive PII (passports, medical records, personal data). Permanent storage without encryption or access controls violates privacy regulations.
**Fix:** Implement temporary storage with automatic cleanup, or encrypt stored files. Add data retention policy.

### 🔴 Reliability & Error Handling Issues

**No Timeout Protection**
```tsx
const response = await client.messages.create({...});
```
**Issue:** LLM calls can hang indefinitely, blocking the entire server. No retry logic or circuit breaker.
**Fix:** Add configurable timeouts, retry logic with exponential backoff, and circuit breaker pattern.

**Global State Anti-Pattern**
```tsx
global.extractions = global.extractions || [];
global.extractions.push(result);
```
**Issue:** Global state is not thread-safe, doesn't persist across restarts, and creates memory leaks. In production with multiple server instances, this data would be lost.
**Fix:** Use proper database storage with transactions and proper schema design.

**No JSON Parsing Error Handling**
```tsx
const result = JSON.parse(response.content[0].text);
```
**Issue:** LLM responses may not be valid JSON, contain markdown formatting, or include explanatory text. This will crash the application.
**Fix:** Implement robust JSON extraction that handles markdown fences, finds outermost braces, and provides repair prompts.

### 🔴 Architectural Issues

**Broad, Non-Specific Prompt**
```tsx
text: 'Extract all information from this maritime document and return as JSON.',
```
**Issue:** Generic prompts produce inconsistent, hallucinated results. No domain-specific guidance for maritime documents.
**Fix:** Use structured prompts with taxonomy constraints, field definitions, and output format specifications.

**No File Validation**
```tsx
const file = req.file;
if (!file) {
  res.status(400).json({ error: 'No file uploaded' });
  return;
}
```
**Issue:** No MIME type validation, file size limits, or content verification. Could accept malicious files.
**Fix:** Validate against allowed MIME types, enforce size limits, and verify file content.

**Opus Model Cost Concerns**
```tsx
model: 'claude-opus-4-6',
```
**Issue:** Opus is the most expensive Anthropic model. For document extraction, Haiku would provide better cost-performance ratio.
**Fix:** Use Haiku for extraction tasks, reserve Opus for complex validation logic.

### 🟡 Code Quality Issues

**Missing TypeScript Types**
```tsx
const file = req.file;
```
**Issue:** Using `any` types defeats TypeScript's type safety benefits.
**Fix:** Define proper interfaces for file uploads and API responses.

**Poor Error Messages**
```tsx
res.status(500).json({ error: 'Something went wrong' });
```
**Issue:** Generic error messages don't help debugging or provide user guidance.
**Fix:** Use specific error codes and actionable error messages.

**No Logging or Monitoring**
```tsx
console.log('Error:', error);
```
**Issue:** Console logging isn't suitable for production. No structured logging or metrics.
**Fix:** Implement proper logging framework with structured logs and monitoring hooks.

## Teaching Moment: Security-First Development

The most important lesson here is that security considerations must be baked into the development process from day one, not added as an afterthought. When handling sensitive data like maritime documents (which contain passports, medical records, and personal information), you need to:

1. **Never commit secrets** - Use environment variables and `.env.example` files
2. **Minimize data retention** - Store data only as long as necessary, encrypt when at rest
3. **Fail securely** - Never expose internal errors or system details to users
4. **Validate inputs rigorously** - Treat all user inputs as potentially malicious

This PR would have benefited from a security review checklist run before submission. Going forward, I'd recommend adding automated security scanning (like Snyk or CodeQL) to the CI/CD pipeline.

## Recommendations

1. **Immediate:** Revert the file storage and hardcoded key changes
2. **Short-term:** Implement proper database storage and error handling
3. **Long-term:** Add comprehensive input validation, timeout handling, and structured logging

The core idea is sound, but the implementation needs significant hardening for production use. I'd be happy to pair on refactoring this to production-ready code.
