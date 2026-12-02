/**
 * Runs before every test file: loads .env, then points the app at the test database/Redis DB
 * and forces safe settings (mock OTP, silent logs).
 */
import { applyTestEnv } from './test-env';

applyTestEnv();
