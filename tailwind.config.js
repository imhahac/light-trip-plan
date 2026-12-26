/** @type {import('tailwindcss').Config} */
export default {
    darkMode: 'class',
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        extend: {
            fontFamily: {
                sans: [
                    '"Plus Jakarta Sans"',
                    '"Noto Sans TC"',
                    '-apple-system',
                    'BlinkMacSystemFont',
                    '"Segoe UI"',
                    'Roboto',
                    'sans-serif',
                ],
            },
            boxShadow: {
                '2xs': '0 1px 1px rgb(15 23 42 / 0.04)',
                xs: '0 1px 2px rgb(15 23 42 / 0.06)',
            },
            backdropBlur: {
                xs: '2px',
            },
            borderWidth: {
                3: '3px',
            },
            spacing: {
                '0.2': '1px',
            },
        },
    },
    plugins: [],
};
