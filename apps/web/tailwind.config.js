/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{vue,ts}'],
  theme: {
    extend: {
      colors: {
        lemon: '#FFE600',
        gold: '#FFD500',
        mustard: '#E8B900',
        emerald: '#168A50',
        forest: '#075B37',
        cream: '#FFFBEA',
        ink: '#1F2A1F',
        ludo: { red: '#E8424C', green: '#1FA35B', yellow: '#F5C400', blue: '#2F7DE1' },
      },
      fontFamily: {
        display: ['"Baloo 2"', 'Nunito', 'system-ui', 'sans-serif'],
        body: ['Nunito', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        glass: '0 8px 32px rgba(7, 91, 55, 0.12), inset 0 1px 0 rgba(255,255,255,0.6)',
        glow: '0 0 24px rgba(255, 213, 0, 0.65)',
        'glow-green': '0 0 22px rgba(22, 138, 80, 0.55)',
        jelly: '0 6px 0 #C99A00, 0 10px 18px rgba(0,0,0,0.12)',
        'jelly-green': '0 6px 0 #04442A, 0 10px 18px rgba(0,0,0,0.15)',
      },
      borderRadius: { '4xl': '2rem' },
      keyframes: {
        float: { '0%,100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-8px)' } },
        jelly: {
          '0%,100%': { transform: 'scale(1,1)' },
          '30%': { transform: 'scale(1.12,0.88)' },
          '45%': { transform: 'scale(0.92,1.08)' },
          '60%': { transform: 'scale(1.04,0.96)' },
          '75%': { transform: 'scale(0.98,1.02)' },
        },
        shimmer: { '0%': { backgroundPosition: '-200% 0' }, '100%': { backgroundPosition: '200% 0' } },
        pop: { '0%': { transform: 'scale(.6)', opacity: '0' }, '70%': { transform: 'scale(1.06)', opacity: '1' }, '100%': { transform: 'scale(1)' } },
        glowpulse: { '0%,100%': { boxShadow: '0 0 12px rgba(255,213,0,.5)' }, '50%': { boxShadow: '0 0 28px rgba(255,213,0,.95)' } },
        rise: { '0%': { transform: 'translateY(0)', opacity: '1' }, '100%': { transform: 'translateY(-60px)', opacity: '0' } },
      },
      animation: {
        float: 'float 4s ease-in-out infinite',
        jelly: 'jelly .55s ease',
        shimmer: 'shimmer 2.4s linear infinite',
        pop: 'pop .35s cubic-bezier(.2,.9,.3,1.3) both',
        glowpulse: 'glowpulse 1.6s ease-in-out infinite',
        rise: 'rise 1.2s ease-out forwards',
      },
    },
  },
  plugins: [],
};
