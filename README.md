# Smart Maritime Document Extractor (SMDE)

A production-ready backend service for extracting structured data from maritime seafarer documents using vision-capable LLMs. Built with Node.js, TypeScript, PostgreSQL, and Redis.

## Features

- **Document Extraction**: Process maritime certificates, passports, medical exams using LLM vision
- **Async Processing**: Queue-based processing for reliable handling of large documents
- **Deduplication**: SHA-256 based deduplication prevents redundant processing
- **Cross-Document Validation**: Compliance checking across multiple documents
- **Rate Limiting**: Token bucket rate limiting (10 requests/minute per IP)
- **Health Monitoring**: Comprehensive dependency health checks
- **Provider Abstraction**: Easy switching between LLM providers (Anthropic, Google, etc.)
- **Webhook Support**: Optional async callbacks when jobs complete
- **Retry Logic**: Re-queue failed extraction jobs
- **Expiry Alerts**: Query documents expiring within specified timeframe

## Quick Start

### Prerequisites

- Node.js 20+
- PostgreSQL 15+
- Redis 7+
- LLM API key (Anthropic recommended for free tier)

### 1. Clone and Install

```bash
git clone <your-repo-url>
cd smart-maritime-document-extractor
npm install
```

### 2. Environment Setup

```bash
cp .env.example .env
```

Edit `.env` with your configuration:

```bash
# Database
DATABASE_URL=postgresql://smde_user:smde_password@localhost:5432/smde

# Redis (for queue)
REDIS_URL=redis://localhost:6379

# LLM Provider (choose one)
LLM_PROVIDER=anthropic
LLM_MODEL=claude-haiku-4-5-20251001
LLM_API_KEY=your-anthropic-api-key-here

# Optional: Google Gemini
# LLM_PROVIDER=google
# LLM_MODEL=gemini-2.0-flash
# LLM_API_KEY=your-gemini-api-key-here
```

**Note:** See [SETUP_LOCAL.md](./SETUP_LOCAL.md) for local development without Docker.

### 3. Database Setup

#### Option A: Docker (Recommended)

```bash
docker compose up -d
```

#### Option B: Local PostgreSQL + Redis

Install PostgreSQL and Redis locally, then create database:

```sql
CREATE DATABASE smde;
CREATE USER smde_user WITH PASSWORD 'smde_password';
GRANT ALL PRIVILEGES ON DATABASE smde TO smde_user;
```

### 4. Initialize Database

```bash
npm run db:migrate
```

### 5. Start the Service

```bash
npm run dev  # Development with auto-reload
# or
npm start    # Production
```

The service will be available at `http://localhost:3000`

## API Endpoints

### POST /api/extract
Extract data from a maritime document.

**Request:**
```bash
curl -X POST http://localhost:3000/api/extract \
  -F "document=@certificate.pdf" \
  -F "sessionId=optional-session-id"
```

**Response (Sync):**
```json
{
  "id": "uuid",
  "sessionId": "uuid",
  "documentType": "COC",
  "holderName": "John Doe",
  "isExpired": false,
  "fields": [...],
  "validity": {...},
  "flags": [...]
}
```

### GET /api/jobs/:jobId
Poll async extraction job status.

### GET /api/sessions/:sessionId
Get all documents in a session.

### POST /api/sessions/:sessionId/validate
Cross-document compliance validation.

### GET /api/sessions/:sessionId/report
Generate compliance report.


###API Testing

### Postman Collection
Import `SMDE_API.postman_collection.json` into Postman for interactive API testing.

### curl Examples

```bash
# Check health
curl http://localhost:3000/api/health

# Extract a document
curl -X POST http://localhost:3000/api/extract \
  -F "document=@certificate.pdf"

# Get session summary
curl http://localhost:3000/api/sessions/{sessionId}

# Get expiring documents
curl http://localhost:3000/api/sessions/{sessionId}/expiring?withinDays=90
# Run tests
npm run test:integration
```

### Manual Testing with Sample Data

```bash
# Extract a document
curl -X POST http://localhost:3000/api/extract \
  -F "document=@sample_certificate.jpg"

# Check health
curl http://localhost:3000/api/health
```

## Architecture

### Tech Stack
- **Runtime**: Node.js 20+ with TypeScript
- **Web Framework**: Express.js with middleware
- **Database**: PostgreSQL with JSONB for dynamic fields
- **Queue**: BullMQ with Redis for async processing
- **LLM**: Provider abstraction supporting Anthropic, Google, etc.
- **File Handling**: Multer for multipart uploads

### Key Components

1. **LLM Service**: Provider abstraction with retry logic and JSON repair
2. **Queue Manager**: BullMQ-based async processing with job state tracking
3. **Extraction Service**: Core business logic with deduplication
4. **Rate Limiter**: Database-backed token bucket algorithm
5. **Health Checks**: Dependency monitoring for production readiness

### Database Schema

- `sessions`: Document upload sessions
- `extractions`: Processed document results
- `jobs`: Async processing jobs
- `validations`: Cross-document compliance checks
- `rate_limits`: Rate limiting state

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `NODE_ENV` | development | Environment mode |
| `PORT` | 3000 | Server port |
| `DATABASE_URL` | - | PostgreSQL connection string |
| `REDIS_URL` | redis://localhost:6379 | Redis connection URL |
| `LLM_PROVIDER` | anthropic | LLM provider (anthropic, google) |
| `LLM_MODEL` | claude-haiku-4-5-20251001 | Model identifier |
| `LLM_API_KEY` | - | API key for LLM provider |
| `MAX_FILE_SIZE_MB` | 10 | Maximum upload file size |
| `RATE_LIMIT_MAX_REQUESTS` | 10 | Requests per minute per IP |

## Development

### Project Structure
```
src/
├── config/          # Configuration management
├── db/             # Database connection and migrations
├── routes/         # API route handlers
├── services/       # Business logic services
├── types/          # TypeScript type definitions
├── prompts/        # LLM prompt templates
└── utils/          # Utility functions
```

### Adding New LLM Providers

1. Implement the `LLMProvider` interface
2. Add provider initialization in `services/llm.ts`
3. Update environment configuration

### Database Migrations

```bash
# Create new migration
# Edit src/db/migrate.ts

# Run migrations
npm run db:migrate

# Reset database (development only)
npm run db:reset
```

## Deployment

### Docker Deployment

```bash
# Build and run
docker build -t smde .
docker run -p 3000:3000 --env-file .env smde
```

### Production Checklist

- [ ] Set `NODE_ENV=production`
- [ ] Configure production database and Redis
- [ ] Set up monitoring and alerting
- [ ] Configure log aggregation
- [ ] Set up backup procedures
- [ ] Configure rate limiting appropriately
- [ ] Set up SSL/TLS termination
- [ ] Configure API gateway for authentication

## Troubleshooting

### Common Issues

**Database Connection Failed**
```bash
# Check PostgreSQL is running
docker compose ps

# Verify connection string
psql $DATABASE_URL -c "SELECT 1"
```

**Redis Connection Failed**
```bash
# Check Redis is running
redis-cli ping
```

**LLM API Errors**
- Verify API key is valid and has credits
- Check rate limits for your provider
- Ensure model name is correct for your provider

**File Upload Issues**
- Check file size limits
- Verify MIME type is supported (image/jpeg, image/png, application/pdf)
- Ensure upload directory has write permissions

### Logs

```bash
# View application logs
npm run dev  # Development logs in console

# Production logs (configure logging framework)
```

## Contributing

1. Fork the repository
2. Create a feature branch
3. Add tests for new functionality
4. Ensure all tests pass
5. Submit a pull request

## License

This project is licensed under the MIT License - see the LICENSE file for details.

## Support

For questions or issues:
- Check the troubleshooting section above
- Review the ADR.md for architecture decisions
- Open an issue on GitHub
