/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.eval.json' }] },
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/eval'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  // Tests must never reach OpenAI or real infra; see jest.setup.js
  setupFiles: ['<rootDir>/jest.setup.js'],
};
