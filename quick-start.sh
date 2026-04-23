#!/bin/bash
# SMDE Quick Start Script
# This script demonstrates the key features of the Smart Maritime Document Extractor

set -e

echo "🚀 Smart Maritime Document Extractor - Quick Start"
echo "=================================================="
echo ""

# Check dependencies
echo "✓ Checking dependencies..."
command -v node > /dev/null || { echo "❌ Node.js is required but not installed"; exit 1; }
command -v psql > /dev/null || { echo "❌ PostgreSQL is required - see SETUP_LOCAL.md"; exit 1; }
command -v redis-cli > /dev/null || { echo "⚠️  Redis not found - queue features disabled"; }

echo "✓ Node.js: $(node --version)"
echo "✓ PostgreSQL: $(psql --version | head -n1)"
echo ""

# Check environment
echo "📋 Checking environment setup..."
if [ ! -f .env ]; then
  echo "⚠️  .env file not found. Creating from .env.example..."
  cp .env.example .env
  echo "⚠️  Please edit .env with your API key before running the service"
fi

# Install dependencies
echo "📦 Installing dependencies..."
if [ ! -d node_modules ]; then
  npm install --quiet
  echo "✓ Dependencies installed"
else
  echo "✓ Dependencies already installed"
fi

# Build TypeScript
echo "🔨 Building project..."
npm run build --quiet
echo "✓ Build complete"

# Run database migrations
echo "🔄 Running database migrations..."
npm run db:migrate > /dev/null 2>&1 && echo "✓ Database ready" || {
  echo "⚠️  Database migration failed - make sure PostgreSQL is running"
  echo "   See SETUP_LOCAL.md for setup instructions"
}

echo ""
echo "✅ Setup complete!"
echo ""
echo "Next steps:"
echo "1. Fill in your LLM_API_KEY in .env"
echo "2. Start the service: npm run dev"
echo "3. Test the API: curl http://localhost:3000/api/health"
echo ""
echo "Documentation:"
echo "  • README.md          - API documentation and features"
echo "  • ADR.md             - Architecture decisions"
echo "  • CODE_REVIEW.md     - Code quality insights"
echo "  • SETUP_LOCAL.md     - Local development guide"
echo ""
echo "API Testing:"
echo "  • Import SMDE_API.postman_collection.json into Postman"
echo "  • Or use: npm run test:integration"
