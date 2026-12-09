require('dotenv').config();
const axios = require('axios');

const ADMIN_SECRET = process.env.ADMIN_SECRET;
if (!ADMIN_SECRET) {
    console.error('Error: ADMIN_SECRET environment variable is required.');
    process.exit(1);
}
const PORT = process.env.PORT || 3000;
const API_URL = `http://127.0.0.1:${PORT}/api/admin/redeploy-all`;

async function rerun() {
    console.log('--- Zeeploy App Restoration Script ---');
    console.log(`Target: ${API_URL}`);

    try {
        console.log('Triggering bulk redeployment...');
        const response = await axios.post(API_URL, {}, {
            headers: {
                'x-admin-secret': ADMIN_SECRET
            }
        });

        console.log('Success!');
        console.log(`Message: ${response.data.message}`);
        console.log(`App Count: ${response.data.count}`);
        console.log('---------------------------------------------------');
        console.log('Restoration process started in the background.');
        console.log('Please monitor your application logs to see progress:');
        console.log('  pm2 logs');
        console.log('---------------------------------------------------');

    } catch (error) {
        console.error('Error triggering redeployment:');
        if (error.response) {
            // Server responded with a status code outside of 2xx
            console.error(`Status: ${error.response.status}`);
            console.error(`Data: ${JSON.stringify(error.response.data)}`);
            if (error.response.status === 403 || error.response.status === 401) {
                console.error('Hint: Check if ADMIN_SECRET in .env matches the script.');
            }
        } else if (error.request) {
            // The request was made but no response was received
            console.error('No response received. Is the server running?');
            console.error(error.message);
        } else {
            // Something happened in setting up the request that triggered an Error
            console.error('Error:', error.message);
        }
    }
}

rerun();
