const fs = require('fs');
const path = require('path');
const { GoogleGenerativeAI } = require("@google/generative-ai");
const NodeCache = require("node-cache");
const { JSDOM } = require("jsdom");

// Initialize Cache (StdTTL: 1 hour)
const chatCache = new NodeCache({ stdTTL: 3600 });

// Global variable to store docs text
let docsContext = "";

// Initialize Gemini
let genAI;
let model;

/**
 * Initializes the Chat Service
 * - Loads context from docs.html
 * - Sets up Gemini API
 */
function initializeChatService() {
    try {
        console.log("Initializing Chat Service...");

        // 1. Load Documentation
        const docsPath = path.join(__dirname, '../docs.html');
        if (fs.existsSync(docsPath)) {
            const html = fs.readFileSync(docsPath, 'utf8');
            const dom = new JSDOM(html);
            // Extract text from specific sections to avoid noise
            const content = dom.window.document.querySelector('main').textContent;
            // Clean up whitespace
            docsContext = content.replace(/\s+/g, ' ').trim();
            console.log("Docs context loaded. Length:", docsContext.length);
        } else {
            console.warn("Usage: docs.html not found. Chatbot will have no context.");
        }

        // 2. Setup Gemini
        const apiKey = process.env.GEMINI_API_KEY;
        if (apiKey) {
            genAI = new GoogleGenerativeAI(apiKey);
            model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
            console.log("Gemini API initialized.");
        } else {
            console.warn("GEMINI_API_KEY not set. Chatbot will use fallback mode only.");
        }

    } catch (error) {
        console.error("Failed to initialize Chat Service:", error);
    }
}

/**
 * Fallback Search: Simple keyword matching if API fails
 */
function localSearch(query) {
    console.log("Using Local Fallback Search for:", query);
    if (!docsContext) return "I apologize, but I cannot access the documentation right now.";

    const queryTerms = query.toLowerCase().split(' ').filter(t => t.length > 3);
    if (queryTerms.length === 0) return "Please ask a more specific question about Zeeploy.";

    // Simple sentence extraction (very naive)
    const sentences = docsContext.split('. ');
    const relevantSentences = sentences.filter(s => {
        const sLower = s.toLowerCase();
        return queryTerms.some(term => sLower.includes(term));
    });

    if (relevantSentences.length > 0) {
        // Return top 3 sentences
        return "I'm having trouble connecting to my brain, but here is what I found in the docs:\n\n" +
            relevantSentences.slice(0, 3).join('. ') + ".";
    }

    return "I am currently offline and couldn't find a specific answer in the docs. Please try again later.";
}

/**
 * Process a user question
 */
async function getChatResponse(userQuestion) {
    if (!userQuestion) return "Please ask a question.";

    // 1. Check Cache
    const cacheKey = userQuestion.toLowerCase().trim();
    const cachedResponse = chatCache.get(cacheKey);
    if (cachedResponse) {
        console.log("Cache hit for:", userQuestion);
        return { answer: cachedResponse, source: 'cache' };
    }

    // 2. Try Gemini API
    if (model) {
        try {
            console.log("Querying Gemini for:", userQuestion);

            const prompt = `
            You are Zeeploy Customer Support AI. You answer questions strictly based on the provided context. 
            Do NOT mention you are Gemini, Google, or an AI language model from Google.  
            If the answer is not in the context, say "I cannot find that information in the Zeeploy documentation."
            Keep answers concise and helpful. Markdown is allowed.

            Context:
            ${docsContext}

            User Question: ${userQuestion}
            `;

            const result = await model.generateContent(prompt);
            const response = await result.response;
            const text = response.text();

            // Cache the successful response
            chatCache.set(cacheKey, text);

            return { answer: text, source: 'gemini' };

        } catch (error) {
            console.error("Gemini API Error:", error.message);
            // Fallthrough to local search
        }
    }

    // 3. Fallback
    const fallbackResponse = localSearch(userQuestion);
    return { answer: fallbackResponse, source: 'fallback' };
}

module.exports = {
    initializeChatService,
    getChatResponse
};
