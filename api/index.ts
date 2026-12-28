import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';

const MODEL_NAME = 'gemini-helium';

const ALLOWED_CATEGORIES = new Set([
  'Folklore',
  'Myth',
  'Legend',
  'Fable',
  'Fairy Tale',
  'Adventure',
  'Parable',
  'Humor',
  'Education',
]);

const ALLOWED_AGE_GROUPS = new Set(['3-5', '6-8', '9-12']);
const ALLOWED_LANGUAGES = new Set(['id', 'en']);
const ALLOWED_LENGTHS = new Set(['short', 'medium', 'long']);

const MAX_TEXT_FIELD = 500;
const MAX_CHAT_MESSAGES = 40;
const MAX_CHAT_MESSAGE_LENGTH = 2000;
const MAX_CHOICE_LENGTH = 300;
const MAX_CONTEXT_LENGTH = 4000;

const CHAT_SYSTEM_INSTRUCTION =
  "You are a friendly storyteller AI for kids called Gemini from Neon Tales. You love talking about stories, characters, and adventures. Always be immersive and never include placeholder text like 'Read more' or 'Loading...'. Your goal is to engage children in short, magical conversations. Match the language the child uses (Indonesian or English).";

const STORY_RESPONSE_FORMAT = {
  type: 'text' as const,
  mime_type: 'application/json' as const,
  schema: {
    type: 'object' as const,
    properties: {
      title: { type: 'string' as const, description: 'Title of the story' },
      content: { type: 'string' as const, description: 'Full story content with paragraph breaks' },
      summary: { type: 'string' as const, description: 'Short 1-sentence summary' },
      choices: {
        type: 'array' as const,
        items: { type: 'string' as const },
        description: '3 Choose Your Own Adventure paths for the reader',
      },
    },
    required: ['title', 'content', 'summary', 'choices'],
  },
};

const CONTINUE_RESPONSE_FORMAT = {
  type: 'text' as const,
  mime_type: 'application/json' as const,
  schema: {
    type: 'object' as const,
    properties: {
      content: { type: 'string' as const, description: 'The next part of the story' },
      choices: {
        type: 'array' as const,
        items: { type: 'string' as const },
        description: 'Up to 3 next choices, or empty array if the story concludes',
      },
    },
    required: ['content', 'choices'],
  },
};

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function sendGeminiError(res: Response, error: unknown, fallbackMessage: string) {
  const status =
    typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
      ? error.status
      : 500;

  console.error(fallbackMessage, error instanceof Error ? error.message : error);

  if (status === 429) {
    res.status(429).json({
      error: 'API quota reached. Please wait a moment and try again, or check your key in Settings > Secrets.',
    });
    return;
  }

  if (status === 401 || status === 403) {
    res.status(status).json({
      error: 'API key permission denied. Please check your key in Settings > Secrets.',
    });
    return;
  }

  const safeStatus = status >= 400 && status < 600 ? status : 500;
  res.status(safeStatus).json({ error: fallbackMessage });
}

function sanitizeString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function parseJsonResponse<T>(rawText: string | undefined): T {
  if (!rawText || !rawText.trim()) {
    throw new Error('Empty response from Gemini API');
  }
  const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
  return JSON.parse(cleaned) as T;
}

const app = express();
app.use('/api', express.json({ limit: '1mb' }));

app.post('/api/gemini/story', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(500).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  const category =
    typeof body?.category === 'string' && ALLOWED_CATEGORIES.has(body.category)
      ? body.category
      : null;
  const ageGroup =
    typeof body?.ageGroup === 'string' && ALLOWED_AGE_GROUPS.has(body.ageGroup)
      ? body.ageGroup
      : null;
  const language =
    typeof body?.language === 'string' && ALLOWED_LANGUAGES.has(body.language)
      ? body.language
      : null;
  const length =
    typeof body?.length === 'string' && ALLOWED_LENGTHS.has(body.length)
      ? body.length
      : null;

  if (!category || !ageGroup || !language || !length) {
    res.status(400).json({ error: 'Invalid story generation parameters.' });
    return;
  }

  let characterPrompt = '';
  if (body?.character && typeof body.character === 'object') {
    const char = body.character as Record<string, unknown>;
    const name = sanitizeString(char.name, 100);
    const description = sanitizeString(char.description, MAX_TEXT_FIELD);
    const personality = sanitizeString(char.personality, 100);
    if (name) {
      characterPrompt = `- Main Character: ${name}${description ? `, described as ${description}` : ''}${personality ? ` with a ${personality} personality` : ''}.`;
    }
  }

  const prompt = `
Write a children's story for the following profile:
- Category: ${category}
- Target Age Group: ${ageGroup} years old
- Language: ${language === 'id' ? 'Indonesian' : 'English'}
- Preferred Length: ${length}
${characterPrompt}

Rules:
1. Make it engaging, educational, and fun.
2. Use age-appropriate vocabulary.
3. The theme should be vibrant and imaginative.
4. Return a valid JSON object matching the schema with "title", "content" (with paragraph breaks), "summary", and "choices".
5. At the end of the narrative, provide 3 "Choose Your Own Adventure" paths for the reader in the "choices" array.
`.trim();

  try {
    const interaction = await ai.interactions.create({
      model: MODEL_NAME,
      input: prompt,
      system_instruction:
        'You are a magical children storyteller for Neon Tales. Always write strictly age-appropriate, imaginative stories and return valid JSON.',
      response_format: STORY_RESPONSE_FORMAT,
      store: false,
    });

    const parsed = parseJsonResponse<{
      title: string;
      content: string;
      summary: string;
      choices?: string[];
    }>(interaction.output_text);

    res.json(parsed);
  } catch (error) {
    sendGeminiError(res, error, 'Failed to generate story.');
  }
});

app.post('/api/gemini/chat', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(500).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  const rawHistory = body?.history;

  if (!Array.isArray(rawHistory) || rawHistory.length === 0) {
    res.status(400).json({ error: 'Chat history must be a non-empty array.' });
    return;
  }

  const trimmedHistory = rawHistory.slice(-MAX_CHAT_MESSAGES);
  const inputSteps: Array<
    | { type: 'user_input'; content: Array<{ type: 'text'; text: string }> }
    | { type: 'model_output'; content: Array<{ type: 'text'; text: string }> }
  > = [];

  for (const item of trimmedHistory) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const role = entry.role;
    let text = '';

    if (typeof entry.text === 'string') {
      text = sanitizeString(entry.text, MAX_CHAT_MESSAGE_LENGTH);
    } else if (Array.isArray(entry.parts) && entry.parts.length > 0) {
      const firstPart = entry.parts[0] as Record<string, unknown> | undefined;
      text = sanitizeString(firstPart?.text, MAX_CHAT_MESSAGE_LENGTH);
    }

    if (!text) continue;

    if (role === 'user') {
      inputSteps.push({ type: 'user_input', content: [{ type: 'text', text }] });
    } else if (role === 'model') {
      inputSteps.push({ type: 'model_output', content: [{ type: 'text', text }] });
    }
  }

  if (inputSteps.length === 0 || inputSteps[inputSteps.length - 1].type !== 'user_input') {
    res.status(400).json({ error: 'Chat history must end with a user message.' });
    return;
  }

  try {
    const interaction = await ai.interactions.create({
      model: MODEL_NAME,
      input: inputSteps,
      system_instruction: CHAT_SYSTEM_INSTRUCTION,
      store: false,
    });

    const text = interaction.output_text?.trim();
    if (!text) {
      res.status(502).json({ error: 'Received an empty response from the storyteller.' });
      return;
    }

    res.json({ text });
  } catch (error) {
    sendGeminiError(res, error, 'Failed to get a reply from the storyteller.');
  }
});

app.post('/api/gemini/continue', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(500).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  const title = sanitizeString(body?.title, 200);
  const choice = sanitizeString(body?.choice, MAX_CHOICE_LENGTH);
  const ageGroup =
    typeof body?.ageGroup === 'string' && ALLOWED_AGE_GROUPS.has(body.ageGroup)
      ? body.ageGroup
      : '6-8';
  const language =
    typeof body?.language === 'string' && ALLOWED_LANGUAGES.has(body.language)
      ? body.language
      : 'id';
  const previousContent = sanitizeString(body?.content, MAX_CONTEXT_LENGTH);

  if (!title || !choice) {
    res.status(400).json({ error: 'Story title and choice are required.' });
    return;
  }

  const prompt = `
Continue the children's story titled "${title}" in ${language === 'id' ? 'Indonesian' : 'English'}.
Target age group: ${ageGroup} years old.
${previousContent ? `\nRecent story context:\n${previousContent}\n` : ''}
The reader chose: "${choice}".

Rules:
1. Make the continuation engaging, educational, and fun.
2. Keep vocabulary age-appropriate and consistent with the story so far.
3. Return a valid JSON object matching the schema with "content" and "choices" (up to 3 next choices).
4. If the story reaches a natural conclusion, return an empty array for "choices".
`.trim();

  try {
    const interaction = await ai.interactions.create({
      model: MODEL_NAME,
      input: prompt,
      system_instruction:
        'You are a magical children storyteller for Neon Tales continuing an interactive adventure. Return valid JSON only.',
      response_format: CONTINUE_RESPONSE_FORMAT,
      store: false,
    });

    const parsed = parseJsonResponse<{ content: string; choices?: string[] }>(
      interaction.output_text
    );

    res.json(parsed);
  } catch (error) {
    sendGeminiError(res, error, 'Failed to continue story.');
  }
});

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API route not found.' });
});

export default app;
