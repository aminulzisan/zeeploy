/**
 * SeeDream 4.0 Image Generation Command (with Guerrilla Mail verification)
 */

const axios = require("axios");
const fs = require("fs");
const path = require("path");
const FormData = require("form-data");
// No mongoose, imap-simple, or mailparser needed

// main command
module.exports = {
  config: {
    name: "sd",
    version: "3.1", // Upped version
    author: "aminulzisan (Guerrilla Mail mod)",
    countDown: 30,
    role: 0,
    shortDescription: { en: "Generate images using SeeDream 4.0" },
    longDescription: { en: "Generate images using SeeDream 4.0 with automated Guerrilla Mail account creation." },
    category: "AI",
    guide: { en: "{pn} <prompt> - Generate image from text" }
  },

  langs: {
    en: {
        missingPrompt: "⚠️ Please provide a prompt for image generation.",
        processing: "🎨 Generating your image...",
        error: "❌ An error occurred: %1",
        timeout: "⏰ Image generation timeout. Please try again.",
        success: "✅ Image generated successfully!",
        emailFetch: "📧 Creating temporary email...",
        codeFetch: "🔎 Waiting for verification code..."
    }
  },

  onStart: async function ({ api, args, message, event, getLang }) {
    const prompt = args.join(" ");
    if (!prompt) return message.reply(getLang("missingPrompt"));

    api.setMessageReaction("🕐", event.messageID, () => {}, true);
    console.log('🚀 Starting SeeDream image generation...');
    console.log("📝 Prompt:", prompt);

    try {
      const automator = new AIEaseAutomator();

      // 1. Get new temporary email from Guerrilla Mail
      console.log("📧 Creating temporary email with Guerrilla Mail...");
      message.reply(getLang("emailFetch"));
      const email = await automator.createTempEmail();
      console.log("📧 Using email:", email);

      // 2. Send verification code to that email
      console.log('📤 Sending verification code...');
      await automator.sendVerificationCode(email);

      // 3. Wait for and fetch the code
      console.log("⏳ Waiting for verification email to arrive...");
      message.reply(getLang("codeFetch"));
      // This will poll for ~75 seconds (15 attempts * 5s delay)
      const code = await automator.getVerificationCode();
      console.log("✅ Verification Code:", code);

      // 4. Register account
      console.log('📝 Completing registration...');
      const reg = await automator.registerAccount(email, code);
      const token = reg.result.token;
      console.log("✅ Registration successful. Token obtained.");

      // 5. Generate image
      console.log('🎨 Starting image generation...');
      const taskId = await automator.generateImage(token, prompt);
      console.log('📋 Task ID:', taskId);

      // 6. Check result
      console.log('⏳ Waiting for image generation...');
      const result = await automator.checkImageResult(taskId, token);

      if (result?.images?.length) {
        console.log('✅ Image generation completed!');
        api.setMessageReaction("✅", event.messageID, (err) => {}, true);
        const streams = [];
        for (let i = 0; i < result.images.length; i++) {
          const img = result.images[i];
          console.log(`💾 Downloading image ${i + 1}...`);
          const stream = await automator.downloadImageStream(img.url);
          if (stream) streams.push(stream);
        }

        if (streams.length > 0) {
          message.reply({ body: getLang("success"), attachment: streams });
        } else {
            throw new Error("Failed to download generated images");
        }
      } else {
        api.setMessageReaction("❌", event.messageID, (err) => {}, true);
        message.reply(getLang("timeout"));
      }
    } catch (err) {
      console.error('❌ Error:', err.message);
      api.setMessageReaction("❌", event.messageID, (err) => {}, true);
      message.reply(getLang("error", err.message));
    }
  },
};

class AIEaseAutomator {
  constructor() {
    this.baseURL = "https://www.aiease.ai/api/api/user/v2";
    this.genBaseURL = "https://www.aiease.ai/api/api/gen/v2";
    this.guerrillaBaseURL = "https://api.guerrillamail.com/ajax.php";
    this.tempEmail = null;
    this.sidToken = null;

    this.encryptedPassword =
      "h9uZP+JT/TOGKjmzCrKfEDRovJG3qBooaje7l688p5o5peu4kgKuFm3BwcP5sGjW1UOL+fWC1OSGost6PslZr4O8R0TtdDwVMwPiQWGwicx6S337EbWoyKbMOqHkCrVpz+2VPMXPfORVUXZX8Eug/ClBb4NAMoJJqNXPiPz7Eh6oaiZKdH+jXBWhEYRIsYCxaCp8J2wDDF2P+VqcYweVXzQZhU7IqCrY9aBz2tXr7DEinByBN0K2piZddtNXRNOTR3N1bzeEoHht1JGnt7JS3QNg8Jhp66kngfrwNUHipKojAW2sO4ksgnicXepQQ7MgZRII9JfEv3Knomuk4FyqHQ==";
    
    // Define common headers
    this.headers = {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
        'Origin': 'https://www.aiease.ai',
        'Referer': 'https://www.aiease.ai/app/dashboard',
        'Platform': 'web'
    };
  }

  /**
   * Creates a new temporary email address using Guerrilla Mail.
   */
  async createTempEmail() {
    try {
      const response = await axios.get(`${this.guerrillaBaseURL}?f=get_email_address`);
      const data = response.data;
      if (!data.email_addr || !data.sid_token) {
          throw new Error("Failed to create Guerrilla Mail email. API response malformed.");
      }
      this.tempEmail = data.email_addr;
      this.sidToken = data.sid_token;
      return this.tempEmail;
    } catch (error) {
      console.error("Guerrilla Mail init error:", error.message);
      throw new Error("Failed to contact Guerrilla Mail API.");
    }
  }

  /**
   * Polls Guerrilla Mail for the verification code.
   */
  async getVerificationCode(maxAttempts = 15, delay = 5000) {
    if (!this.sidToken) {
      throw new Error("Temporary email session not initialized.");
    }
    
    for (let i = 0; i < maxAttempts; i++) {
      console.log(`⏳ Checking for email... Attempt ${i + 1}/${maxAttempts}`);
      try {
        const checkResponse = await axios.get(`${this.guerrillaBaseURL}?f=check_email&sid_token=${this.sidToken}&seq=0`);
        const emails = checkResponse.data.list;

        if (emails && emails.length > 0) {
          // Find the first email from AIEase, or just the first one if that fails
          const email = emails.find(e => e.mail_from.toLowerCase().includes('aiease')) || emails[0];
          
          if (email) {
            console.log(`📧 Email found: ${email.mail_subject}`);
            // Fetch the full email body
            const fetchResponse = await axios.get(`${this.guerrillaBaseURL}?f=fetch_email&sid_token=${this.sidToken}&email_id=${email.mail_id}`);
            const emailBody = fetchResponse.data.mail_body;
            
            // Regex to find the code
            const match = emailBody.match(/Your register CODE: (\d{6})/i) || emailBody.match(/(\d{6})<\/b> is your register CODE/i) || emailBottom.match(/CODE: (\d{6})/i);
            if (match && match[1]) {
                return match[1];
            } else {
                console.warn("Email found, but code not parsed from body.");
                // Keep polling in case it's the wrong email
            }
          }
        }
      } catch (error) {
        console.warn(`Warning checking email: ${error.message}`);
      }
      // Wait before next poll
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    throw new Error("Failed to retrieve verification code from Guerrilla Mail (Timeout).");
  }

  async sendVerificationCode(email) {
    await axios.post(`${this.baseURL}/sendRegisterCode`, { email }, {
      headers: this.headers
    });
  }

  async registerAccount(email, code) {
    const res = await axios.post(`${this.baseURL}/register`, {
      email,
      password: this.encryptedPassword,
      registerCode: code,
    }, {
      headers: this.headers
    });
    return res.data;
  }

  async generateImage(token, prompt, imageUrls = []) {
    const content = [];
		
    content.push({
        type: "text",
        text: prompt
    });
    
    if (imageUrls && imageUrls.length > 0) {
        for (const imageUrl of imageUrls) {
            content.push({
                type: "image",
                imgUrl: imageUrl
            });
        }
    }

    const payload = {
      genType: "see_dream_img",
      params: {
        content: content,
        command: { 
          resolution: "2K",
          aspectRatio: ""
        },
      },
    };

    const res = await axios.post(`${this.genBaseURL}/genImg`, payload, {
      headers: { 
          ...this.headers,
          'Authorization': `Bearer ${token}`,
          'Referer': 'https://www.aiease.ai/model/seedream-4-0/'
      },
    });
    return res.data.result.taskId;
  }

  async checkImageResult(id, token, maxAttempts = 60) {
    for (let i = 0; i < maxAttempts; i++) {
      console.log(`🔍 Checking result... Attempt ${i + 1}/${maxAttempts}`);
      const r = await axios.get(`${this.genBaseURL}/imgResult/${id}`, {
        headers: { 
            ...this.headers,
            'Authorization': `Bearer ${token}`,
            'Referer': 'https://www.aiease.ai/model/seedream-4-0/'
        },
      });

      const d = r.data;
      
      if (d.code === 200 && d.result?.images?.length > 0) {
        console.log(`✅ Images ready! Count: ${d.result.images.length}`);
        return d.result;
      }

      if (d.code !== 200) {
          console.log(`❌ Error code ${d.code}: ${d.message || 'Unknown error'}`);
          throw new Error(`API Error ${d.code}: ${d.message || 'Image generation failed'}`);
      }

      if (d.code === 200 && d.result && !d.result.images) {
          console.log(`⏳ Still processing...`);
      }

      const waitTime = i < 5 ? 5000 : 10000;
      await new Promise((r) => setTimeout(r, waitTime));
    }
    console.log('⏰ Max attempts reached');
    return null;
  }

  async downloadImageStream(url) {
    try {
        const r = await axios({ 
            url, 
            method: "GET", 
            responseType: "stream",
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
        });
        return r.data;
    } catch (error) {
        console.error('❌ Error downloading image:', error.message);
        return null;
    }
  }
}
