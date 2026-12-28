import { StoryCategory, AgeGroup, StoryLength, Language, Character, Story } from '../types';

async function postJson<T>(url: string, payload: unknown): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `Request failed with status ${response.status}`;
    throw new Error(message);
  }

  return data as T;
}

export const geminiService = {
  generateStory: async (
    category: StoryCategory,
    ageGroup: AgeGroup,
    language: Language,
    length: StoryLength,
    character?: Character
  ): Promise<{ title: string; content: string; summary: string; choices?: string[] }> => {
    return postJson('/api/gemini/story', {
      category,
      ageGroup,
      language,
      length,
      character: character
        ? {
            name: character.name,
            description: character.description,
            personality: character.personality,
          }
        : undefined,
    });
  },

  chat: async (history: { role: 'user' | 'model'; parts: { text: string }[] }[]): Promise<string> => {
    const data = await postJson<{ text: string }>('/api/gemini/chat', { history });
    return data.text;
  },

  continueStory: async (
    previousStory: Story,
    choice: string
  ): Promise<{ content: string; choices?: string[] }> => {
    return postJson('/api/gemini/continue', {
      title: previousStory.title,
      ageGroup: previousStory.ageGroup,
      language: previousStory.language,
      content: previousStory.content.slice(-3500),
      choice,
    });
  },
};
