'use client';
// The campaign generation choices (spec §4.4): theme (10 or "Other…"), length, age group, tone,
// party size and an optional idea. Shared by /admin/generate and /family/generate; the parent form
// supplies the fieldset and the submit button.
import {
  CUSTOM_THEME_MAX,
  DEMO_THEME_SLUGS,
  GENERATION_IDEA_MAX,
  THEMES,
  ThemeId,
  type GenerationInputs,
} from '@questpal/shared';
import { useState } from 'react';

const LENGTHS = [
  ['one-shot', 'One-shot'],
  ['short', 'Short'],
  ['full', 'Full'],
] as const;
const AGES = ['6-8', '9-10', '11-12'] as const;
const TONES = [
  ['silly', 'Silly'],
  ['adventurous', 'Adventurous'],
  ['mysterious', 'Mysterious'],
] as const;

/** The request body from the form's fields: free text only when filled in. */
export function inputsFrom(form: FormData): GenerationInputs {
  const text = (name: string) => String(form.get(name) ?? '').trim() || undefined;
  const themeId = ThemeId.parse(form.get('themeId'));
  return {
    themeId,
    ...(themeId === 'other' && { customTheme: text('customTheme') }),
    length: form.get('length') as GenerationInputs['length'],
    ageGroup: form.get('ageGroup') as GenerationInputs['ageGroup'],
    tone: form.get('tone') as GenerationInputs['tone'],
    partySize: Number(form.get('partySize')),
    ...(text('idea') && { idea: text('idea') }),
  };
}

export function GenerationFields({
  defaultTheme,
  demoMarks = false,
}: {
  defaultTheme: ThemeId;
  /** Admin: mark the themes whose approval becomes a demo one-shot. */
  demoMarks?: boolean;
}) {
  const [themeId, setThemeId] = useState<ThemeId>(defaultTheme);
  const [idea, setIdea] = useState('');
  return (
    <>
      <div className="account-field">
        <label htmlFor="gen-theme">Theme</label>
        <select
          id="gen-theme"
          name="themeId"
          className="field"
          value={themeId}
          onChange={(e) => setThemeId(e.target.value as ThemeId)}
        >
          {ThemeId.options.map((id) => (
            <option key={id} value={id}>
              {THEMES[id].name}
              {demoMarks && DEMO_THEME_SLUGS[id] ? ' (demo)' : ''}
            </option>
          ))}
        </select>
      </div>
      {themeId === 'other' && (
        <div className="account-field">
          <label htmlFor="gen-custom">Your theme</label>
          <input
            id="gen-custom"
            name="customTheme"
            className="field"
            required
            maxLength={CUSTOM_THEME_MAX}
          />
        </div>
      )}
      <Select id="gen-length" name="length" label="Length" options={LENGTHS} />
      <Select
        id="gen-age"
        name="ageGroup"
        label="Age group"
        options={AGES.map((a) => [a, a.replace('-', '–')] as const)}
        defaultValue="9-10"
      />
      <Select id="gen-tone" name="tone" label="Tone" options={TONES} defaultValue="adventurous" />
      <Select
        id="gen-party"
        name="partySize"
        label="Party size"
        options={['1', '2', '3', '4'].map((n) => [n, n] as const)}
        defaultValue="2"
      />
      <div className="account-field">
        <label htmlFor="gen-idea">Idea (optional)</label>
        <textarea
          id="gen-idea"
          name="idea"
          className="field"
          rows={3}
          maxLength={GENERATION_IDEA_MAX}
          value={idea}
          onChange={(e) => setIdea(e.target.value)}
          aria-describedby="gen-idea-count"
        />
        <p id="gen-idea-count" className="account-help">
          {idea.length} / {GENERATION_IDEA_MAX}
        </p>
      </div>
    </>
  );
}

function Select({
  id,
  name,
  label,
  options,
  defaultValue,
}: {
  id: string;
  name: string;
  label: string;
  options: readonly (readonly [string, string])[];
  defaultValue?: string;
}) {
  return (
    <div className="account-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} name={name} className="field" defaultValue={defaultValue}>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}
