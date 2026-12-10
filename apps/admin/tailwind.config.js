/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{vue,ts}'],
  theme: {
    extend: {
      colors: { lemon: '#FFE600', gold: '#FFD500', mustard: '#E8B900', emerald: '#168A50', forest: '#075B37', cream: '#FFFBEA' },
      fontFamily: { display: ['"Baloo 2"', 'Nunito', 'system-ui', 'sans-serif'], body: ['Nunito', 'system-ui', 'sans-serif'] },
      boxShadow: { card: '0 4px 24px rgba(7,91,55,0.08)', glow: '0 0 20px rgba(255,213,0,0.55)' },
    },
  },
  plugins: [],
};
