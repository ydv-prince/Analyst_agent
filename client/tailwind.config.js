/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Obsidian Precision luminance hierarchy
        canvas: '#090A0C',
        panel: '#0E1014',
        surface: '#13161C',
        elevated: '#191D25',
        overlay: '#202530',
        ink: {
          primary: '#F3F4F6',
          secondary: '#9CA3AF',
          muted: '#6B7280',
          faint: '#4B5563',
        },
        accent: {
          DEFAULT: '#5E6AD2',
          hover: '#6E7AE2',
          muted: 'rgba(94, 106, 210, 0.14)',
        },
        status: {
          success: '#10B981',
          warning: '#F59E0B',
          danger: '#EF4444',
          info: '#38BDF8',
        },
        // Retained legacy aliases for backward-compatible token lookups
        scaffold: '#090A0C',
        card: '#13161C',
        brand: {
          primary: '#5E6AD2',
          secondary: '#6E7AE2',
        }
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', 'sans-serif'],
        display: ['Inter', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      boxShadow: {
        hairline: '0 0 0 1px rgba(255, 255, 255, 0.07)',
        panel: '0 16px 40px -12px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.08)',
      }
    },
  },
  plugins: [],
};
