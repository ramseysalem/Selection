// Guarantee tests can never call OpenAI or real infra, regardless of local .env.
process.env.OPENAI_API_KEY = '';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.JWT_SECRET_REFRESH = process.env.JWT_SECRET_REFRESH || 'test-refresh-secret';
delete process.env.REDIS_URL;
