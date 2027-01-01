import { describe } from 'vitest';
import { FEATURES } from './fuzz/names.mjs';
import { written } from './fuzz/names-written.js';

describe('random repositories', () => written(FEATURES.slice(3)));
