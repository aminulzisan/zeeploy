const fs = require('fs');
const path = require('path');
// Import the new SDK
const { GoogleGenAI } = require("@google/genai");
const NodeCache = require("node-cache");
const { JSDOM } = require("jsdom");

// Initialize Cache (StdTTL: 1 hour)
const chatCache = new NodeCache({ stdTTL: 3600 });

// Global variable to store docs text
let docsContext = "";

// Initialize Gemini Client
let aiClient;

/**
 * Initializes the Chat Service
 * - Loads context from docs.html
 * - Sets up Gemini Client
 */
function initializeChatService() {
    try {
        console.log("Initializing Chat Service (New SDK)...");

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

        // 2. Setup Gemini (New SDK)
        const apiKey = process.env.GEMINI_API_KEY;
        if (apiKey) {
            aiClient = new GoogleGenAI({ apiKey: apiKey });
            console.log("Gemini Client initialized.");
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

    if (!docsContext || docsContext.length < 50) {
        console.error("Docs context is empty or too short.");
        return "I apologize, but I'm currently unable to access my knowledge base. Please try again later.";
    }

    // Improved tokenizer
    const queryTerms = query.toLowerCase().replace(/[^\w\s]/g, '').split(' ')
        .filter(t => t.length > 2 && !['the', 'and', 'for', 'but'].includes(t));

    if (queryTerms.length === 0) return "Please ask a more specific question so I can search the documentation.";

    // Split by sentence 
    const sentences = docsContext.match(/[^.!?]+[.!?]+/g) || [];

    // Scoring
    const scoredSentences = sentences.map(s => {
        const sLower = s.toLowerCase();
        let score = 0;
        queryTerms.forEach(term => {
            if (sLower.includes(term)) score += 1;
        });
        return { text: s.trim(), score };
    }).filter(item => item.score > 0);

    scoredSentences.sort((a, b) => b.score - a.score);

    if (scoredSentences.length > 0) {
        const topResults = [...new Set(scoredSentences.slice(0, 3).map(i => i.text))];
        return "I'm having trouble connecting to my AI brain, but here is what I found in the docs:\n\n" +
            topResults.join('\n\n');
    }

    return "I couldn't find a specific answer in the docs for that query. Please check the 'Docs' page manually.";
}

/**
 * Process a user question using Google Gen AI SDK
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

    // 2. Try Gemini API (New SDK)
    if (aiClient) {
        try {
            console.log("Querying Gemini (New SDK) for:", userQuestion);

            // Construct prompts for generateContent
            // The new SDK usually takes a single string or parts. 
            // We pass the prompt as string for simplicity.
            const systemInstruction = `
            You are Zeeploy Customer Support AI. You answer questions strictly based on the provided context. 
            Do NOT mention you are Gemini, Google, or an AI language model from Google.  
            If the answer is not in the context, say "I cannot find that information in the Zeeploy documentation."
            Keep answers concise and helpful. Markdown is allowed.

            Context:
            ${docsContext.substring(0, 30000)} 
            `;
            // Note: Limiting context to avoid token limits if docs are huge, though flash handles 1M tokens.

            const fullPrompt = `${systemInstruction}\n\nUser Question: ${userQuestion}`;

            const response = await aiClient.models.generateContent({
                model: 'gemini-2.0-flash',
                contents: fullPrompt,
            });

            // Extract text from response
            const text = response.text();

            if (text) {
                // Cache the successful response
                chatCache.set(cacheKey, text);
                return { answer: text, source: 'gemini' };
            }

        } catch (error) {
            console.error("Gemini API Error (New SDK):", error.message);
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
