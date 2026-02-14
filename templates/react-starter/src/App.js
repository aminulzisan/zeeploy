import React from 'react';

function App() {
    return (
        <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '100vh',
            fontFamily: 'system-ui, sans-serif',
            background: '#0a0a0a',
            color: '#fff'
        }}>
            <h1 style={{ fontSize: '2.5rem', marginBottom: '0.5rem' }}>🚀 React Starter</h1>
            <p style={{ color: '#94a3b8' }}>Your React app is running!</p>
        </div>
    );
}

export default App;
