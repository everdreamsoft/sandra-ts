/** Scoped styles injected into the component's Shadow DOM. Two themes. */

export interface ThemeVars {
  bg: string;
  panel: string;
  line: string;
  text: string;
  muted: string;
  accent: string; // entities
  accent2: string; // concepts
  danger: string;
}

export const THEMES: Record<'dark' | 'light', ThemeVars> = {
  dark: {
    bg: '#0c0f16',
    panel: '#141a28',
    line: '#232c41',
    text: '#d9deea',
    muted: '#8a93a8',
    accent: '#ffb454',
    accent2: '#5ccfe6',
    danger: '#f2779a',
  },
  light: {
    bg: '#f7f8fb',
    panel: '#ffffff',
    line: '#dde2ec',
    text: '#1c2333',
    muted: '#5f6982',
    accent: '#c97a12',
    accent2: '#0e7e97',
    danger: '#c22f5a',
  },
};

export function css(t: ThemeVars): string {
  return `
:host { display: block; }
* { box-sizing: border-box; }
.root {
  display: flex; flex-direction: column; height: 100%;
  background: ${t.bg}; color: ${t.text};
  font-family: 'IBM Plex Mono', ui-monospace, Menlo, monospace;
  font-size: 12.5px; border: 1px solid ${t.line}; border-radius: 8px; overflow: hidden;
}
.toolbar {
  display: flex; align-items: center; gap: 8px; padding: 8px 10px;
  border-bottom: 1px solid ${t.line}; background: ${t.panel}; position: relative;
}
.toolbar input {
  flex: 1; min-width: 100px; font: inherit; color: ${t.text};
  background: ${t.bg}; border: 1px solid ${t.line}; border-radius: 6px;
  padding: 5px 9px; outline: none;
}
.toolbar input:focus { border-color: ${t.accent2}; }
.toolbar button {
  font: inherit; font-size: 11.5px; cursor: pointer; color: ${t.muted};
  background: transparent; border: 1px solid ${t.line}; border-radius: 6px; padding: 5px 10px;
}
.toolbar button:hover { color: ${t.text}; border-color: ${t.accent}; }
.legend { display: flex; gap: 10px; font-size: 10.5px; color: ${t.muted}; white-space: nowrap; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; vertical-align: -1px; }
.suggestions {
  position: absolute; top: 100%; left: 10px; right: 10px; z-index: 20;
  background: ${t.panel}; border: 1px solid ${t.line}; border-radius: 6px;
  max-height: 220px; overflow: auto; box-shadow: 0 8px 24px rgba(0,0,0,0.35);
}
.suggestions div { padding: 6px 10px; cursor: pointer; border-bottom: 1px solid ${t.line}; }
.suggestions div:hover { background: rgba(128,128,128,0.12); }
.suggestions .sub { color: ${t.muted}; font-size: 10.5px; }
.body { flex: 1; display: flex; min-height: 0; }
.cy { flex: 1; min-width: 0; }
.inspector {
  width: 240px; flex: none; border-left: 1px solid ${t.line}; background: ${t.panel};
  padding: 10px 12px; overflow: auto; font-size: 11.5px;
}
.inspector.hidden { display: none; }
.inspector h4 { margin: 10px 0 4px; font-size: 10px; letter-spacing: 1.4px; text-transform: uppercase; color: ${t.accent2}; }
.inspector .badge {
  display: inline-block; font-size: 10px; padding: 1px 8px; border-radius: 999px;
  border: 1px solid ${t.line}; color: ${t.muted}; margin-bottom: 6px;
}
.inspector .badge.entity { color: ${t.accent}; border-color: ${t.accent}; }
.inspector dl { display: grid; grid-template-columns: minmax(60px, 40%) 1fr; gap: 3px 8px; margin: 0; }
.inspector dt { color: ${t.muted}; overflow: hidden; text-overflow: ellipsis; }
.inspector dd { margin: 0; word-break: break-word; }
.inspector .storage { color: ${t.muted}; white-space: pre-wrap; max-height: 120px; overflow: auto; margin-top: 2px; }
.inspector .link { color: ${t.text}; }
.inspector .verb { color: ${t.accent2}; }
.inspector button { margin-top: 10px; font: inherit; font-size: 11px; cursor: pointer; color: ${t.text}; background: transparent; border: 1px solid ${t.line}; border-radius: 6px; padding: 4px 10px; }
.inspector button:hover { border-color: ${t.accent}; }
.hint { color: ${t.muted}; }
.error {
  position: absolute; bottom: 10px; left: 10px; right: 10px; z-index: 20;
  background: ${t.panel}; border: 1px solid ${t.danger}; color: ${t.danger};
  border-radius: 6px; padding: 7px 10px; font-size: 11.5px;
}
.count { color: ${t.muted}; font-size: 10.5px; white-space: nowrap; }
`;
}
