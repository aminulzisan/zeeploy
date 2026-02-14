import os
from flask import Flask, jsonify

app = Flask(__name__)
PORT = int(os.environ.get('PORT', 8080))

@app.route('/')
def home():
    return jsonify({
        'message': '🚀 Welcome to your Flask app!',
        'status': 'running'
    })

@app.route('/health')
def health():
    return jsonify({'status': 'ok'})

if __name__ == '__main__':
    app.run(host='0.0.0.0', port=PORT)
