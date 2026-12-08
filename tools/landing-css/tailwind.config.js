// Tailwind v3 config for the landing page. Every colour, font and radius reads from
// tokens.css, the same custom properties the studio's styles.css uses.
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["../../frontend/landing.html", "../../frontend/landing-motion.js"],
  theme: {
    extend: {
      colors: {
        canvas: "var(--color-canvas)",
        "surface-1": "var(--color-surface-1)",
        "surface-2": "var(--color-surface-2)",
        "surface-3": "var(--color-surface-3)",
        "surface-4": "var(--color-surface-4)",
        hairline: "var(--color-hairline)",
        "hairline-strong": "var(--color-hairline-strong)",
        ink: "var(--color-ink)",
        "ink-muted": "var(--color-ink-muted)",
        "ink-subtle": "var(--color-ink-subtle)",
        "ink-tertiary": "var(--color-ink-tertiary)",
        accent: "var(--color-accent)",
        "on-accent": "var(--color-on-accent)",
        success: "var(--color-success)",
        warning: "var(--color-warning)",
        danger: "var(--color-danger)",
      },
      fontFamily: {
        sans: ["var(--font-sans)"],
        mono: ["var(--font-mono)"],
      },
      borderRadius: {
        xs: "var(--radius-xs)",
        sm: "var(--radius-sm)",
        md: "var(--radius-md)",
        lg: "var(--radius-lg)",
        xl: "var(--radius-xl)",
        xxl: "var(--radius-xxl)",
      },
      maxWidth: { container: "var(--container)" },
    },
  },
};
