/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          50: '#f6f7f9',
          100: '#eceef2',
          200: '#d5dae2',
          300: '#b0bac9',
          400: '#8595ab',
          500: '#657791',
          600: '#506078',
          700: '#424e62',
          800: '#394353',
          900: '#1f2633',
        },
      },
    },
  },
  plugins: [],
};
