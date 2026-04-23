# Local Development Setup (Without Docker)

This guide covers setting up SMDE for local development on macOS without Docker.

## Prerequisites

- Node.js 20+ ([Download](https://nodejs.org/))
- PostgreSQL 15+ ([Install via Homebrew](https://brew.sh/))
- Redis 7+ ([Install via Homebrew](https://brew.sh/))
- An LLM API key (Anthropic/Google/etc)

## Step-by-Step Setup

### 1. Install PostgreSQL (macOS)

```bash
# Using Homebrew
brew install postgresql

# Start PostgreSQL service
brew services start postgresql

# Verify installation
psql --version
```

### 2. Create Database and User

```bash
# Connect to PostgreSQL
psql postgres

# Create database and user
CREATE DATABASE smde;
CREATE USER smde_user WITH PASSWORD 'smde_password';
GRANT ALL PRIVILEGES ON DATABASE smde TO smde_user;
GRANT ALL PRIVILEGES ON SCHEMA public TO smde_user;

# Exit psql
\q

# Test connection
psql -U smde_user -d smde -h localhost
```

### 3. Install Redis (macOS)

```bash
# Using Homebrew
brew install redis

# Start Redis service
brew services start redis

# Verify installation
redis-cli ping
# Should return: PONG
```

### 4. Set Up SMDE

```bash
# Clone repository
git clone <repo-url>
cd smart-maritime-document-extractor

# Install dependencies
npm install

# Configure environment
cp .env.example .env
# Edit .env with your settings
```

### 5. Run Database Migrations

```bash
npm run db:migrate
# Output: ✓ Migrations completed successfully
```

### 6. Start the Service

```bash
npm run dev
# Output: ✓ Server running on http://localhost:3000
```

### 7. Verify Setup

In another terminal:

```bash
curl http://localhost:3000/api/health
```

Should return:

```json
{
  "status": "OK",
  "version": "1.0.0",
  "uptime": 123,
  "dependencies": {
    "database": "OK",
    "llmProvider": "OK",
    "queue": "OK"
  },
  "timestamp": "2026-04-21T..."
}
```

## Troubleshooting

### PostgreSQL Connection Issues

```bash
# Check if PostgreSQL is running
brew services list | grep postgresql

# If not running
brew services start postgresql

# Test connection
psql -U smde_user -d smde -h localhost
```

### Redis Connection Issues

```bash
# Check if Redis is running
brew services list | grep redis

# If not running
brew services start redis

# Test connection
redis-cli ping
```

### Reset Everything (Development Only)

```bash
# Stop services
brew services stop postgresql
brew services stop redis

# Remove PostgreSQL data (careful!)
rm -rf /usr/local/var/postgres

# Restart and reinitialize
brew services start postgresql
brew services start redis

# Then run: npm run db:migrate
```

## Environment Variables for Local Development

Your `.env` should look like:

```bash
NODE_ENV=development
PORT=3000

# PostgreSQL (local)
DATABASE_URL=postgresql://smde_user:smde_password@localhost:5432/smde
DATABASE_POOL_MIN=2
DATABASE_POOL_MAX=10

# Redis (local)
REDIS_URL=redis://localhost:6379

# LLM Configuration
LLM_PROVIDER=anthropic
LLM_MODEL=claude-haiku-4-5-20251001
LLM_API_KEY=sk-ant-xxxxx  # Your API key

# File Upload
MAX_FILE_SIZE_MB=10
UPLOAD_DIR=./uploads

# Rate Limiting
RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_MAX_REQUESTS=10
```

## Running Tests

```bash
# Unit tests
npm test

# Integration tests (requires running service)
npm run test:integration

# Watch mode
npm test:watch
```

## Database Management

### View Database

```bash
psql -U smde_user -d smde
```

### Common Queries

```sql
-- View all sessions
SELECT * FROM sessions;

-- View all extractions
SELECT id, document_type, holder_name, is_expired FROM extractions;

-- View pending jobs
SELECT * FROM jobs WHERE status IN ('QUEUED', 'PROCESSING');

-- View latest validations
SELECT * FROM validations ORDER BY created_at DESC LIMIT 10;
```

### Reset Database (Development)

```bash
npm run db:reset
npm run db:migrate
```

## Testing with Sample Data

1. Prepare a test document (any JPEG, PNG, or PDF)
2. Use Postman collection: `SMDE_API.postman_collection.json`
3. Or use curl:

```bash
curl -X POST http://localhost:3000/api/extract \
  -F "document=@path/to/document.jpg"
```

## Stopping Services

```bash
brew services stop postgresql
brew services stop redis
```

## Next Steps

- Read [README.md](./README.md) for API documentation
- Review [ADR.md](./ADR.md) for architecture decisions
- Check [CODE_REVIEW.md](./CODE_REVIEW.md) for code quality insights
