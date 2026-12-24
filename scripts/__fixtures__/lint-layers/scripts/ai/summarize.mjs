// Fixture: the layer imports its own modules and the shared ones; the rule is about who imports it.
import { buildPrompt } from './prompt.mjs';
import { createProvider } from '../ai/providers.mjs';
import { finding } from '../lib/lint.mjs';

export const parts = [buildPrompt, createProvider, finding];
