import type { ThemeId } from '../types';

let mermaidModulePromise: Promise<typeof import('mermaid')> | null = null;

export function loadMermaid() {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid');
  }
  return mermaidModulePromise;
}

export function getMermaidConfig(theme: ThemeId) {
  const isDark = theme === 'claude-dark' || theme === 'midnight';
  return {
    startOnLoad: false,
    securityLevel: 'strict' as const,
    theme: 'base' as const,
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Microsoft YaHei UI", sans-serif',
    themeVariables: isDark
      ? {
          darkMode: true,
          background: theme === 'midnight' ? '#171716' : '#262624',
          primaryColor: '#32312D',
          primaryTextColor: '#EAE7DF',
          primaryBorderColor: '#E08666',
          secondaryColor: '#2A2926',
          secondaryTextColor: '#EAE7DF',
          tertiaryColor: '#1F1E1C',
          lineColor: '#9E998E',
          textColor: '#EAE7DF',
          nodeBorder: '#E08666',
          clusterBkg: '#242320',
          clusterBorder: '#4A4842',
          edgeLabelBackground: '#262624',
        }
      : {
          darkMode: false,
          background: theme === 'sepia' ? '#F5EFE2' : '#FAF9F5',
          primaryColor: theme === 'sepia' ? '#EFE7D6' : '#F4F1EA',
          primaryTextColor: '#292622',
          primaryBorderColor: '#D97757',
          secondaryColor: '#EAE6DC',
          secondaryTextColor: '#292622',
          tertiaryColor: '#FFFFFF',
          lineColor: '#7D776C',
          textColor: '#292622',
          nodeBorder: '#D97757',
          clusterBkg: '#F7F5EE',
          clusterBorder: '#DCD6C8',
          edgeLabelBackground: '#FAF9F5',
        },
  };
}
