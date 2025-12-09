import { Hono } from 'hono'
import { streamText } from 'hono/streaming'

type Bindings = {
    AI: any
    MENU_CACHE: R2Bucket
}

const app = new Hono<{ Bindings: Bindings }>()

// --- Step 1: Time & State Logic ---

interface ShopState {
    isOpen: boolean
    status: string
    details: string
}

function getShopState(date: Date): ShopState {
    // Convert to UK time (GMT/BST)
    // Note: Determining DST accurately in a worker without a library like 'luxon' or 'moment-timezone'
    // can be tricky. For this prototype, we'll assume the provided date is already adjusted or use a simplified approach.
    // The prompt says "calculate the current time in the UK".
    // A robust way in standard JS without libs is using toLocaleString with timeZone.

    const ukTimeStr = date.toLocaleString('en-GB', { timeZone: 'Europe/London', hour12: false })
    // ukTimeStr format example: "09/12/2025, 14:40:12"

    // Parse hours and minutes from the UK time string
    const [datePart, timePart] = ukTimeStr.split(', ')
    const [day, month, year] = datePart.split('/').map(Number)
    const [hour, minute] = timePart.split(':').map(Number)

    // Get day of week (0=Sun, 1=Mon, ..., 6=Sat) from the adjusted components
    // We construct a new Date object from the UK parts to get the correct day of week for UK
    // (Note: Month is 0-indexed in JS Date)
    const ukDateObj = new Date(year, month - 1, day, hour, minute)
    const dayOfWeek = ukDateObj.getDay()
    const timeFloat = hour + minute / 60

    // Monday: CLOSED
    if (dayOfWeek === 1) {
        return { isOpen: false, status: 'CLOSED', details: 'We are closed on Mondays.' }
    }

    // Tuesday: Open 17:00 - 22:30
    if (dayOfWeek === 2) {
        if (timeFloat >= 17 && timeFloat < 22.5) {
            return { isOpen: true, status: 'OPEN', details: 'Open until 22:30.' }
        }
        return { isOpen: false, status: 'CLOSED', details: 'We open at 17:00 today.' }
    }

    // Wednesday (3) - Friday (5): Open 15:00 - 22:30 (Happy Hour 17:00-19:00)
    if (dayOfWeek >= 3 && dayOfWeek <= 5) {
        if (timeFloat >= 15 && timeFloat < 22.5) {
            if (timeFloat >= 17 && timeFloat < 19) {
                return { isOpen: true, status: 'HAPPY HOUR', details: 'It is Happy Hour! (17:00-19:00).' }
            }
            return { isOpen: true, status: 'OPEN', details: 'Open until 22:30.' }
        }
        return { isOpen: false, status: 'CLOSED', details: 'We open at 15:00 today.' }
    }

    // Saturday: Open 12:30 - 22:30 (BOGO Deal 13:00-15:00)
    if (dayOfWeek === 6) {
        if (timeFloat >= 12.5 && timeFloat < 22.5) {
            if (timeFloat >= 13 && timeFloat < 15) {
                return { isOpen: true, status: 'BOGO DEAL', details: 'Buy One Get One Free is ON! (13:00-15:00).' }
            }
            return { isOpen: true, status: 'OPEN', details: 'Open until 22:30.' }
        }
        return { isOpen: false, status: 'CLOSED', details: 'We open at 12:30 today.' }
    }

    // Sunday: Brunch 11:00 - 15:00; Main Menu until 21:30
    if (dayOfWeek === 0) {
        if (timeFloat >= 11 && timeFloat < 21.5) {
            if (timeFloat < 15) {
                return { isOpen: true, status: 'BRUNCH', details: 'Serving Brunch until 15:00.' }
            }
            return { isOpen: true, status: 'OPEN', details: 'Main menu until 21:30.' }
        }
        return { isOpen: false, status: 'CLOSED', details: 'We open at 11:00 for Brunch.' }
    }

    return { isOpen: false, status: 'CLOSED', details: 'Closed.' }
}

// --- Menu Caching Functions ---

interface MenuData {
    pizzas: Array<{ name: string; price: string; description: string }>
    sides: Array<{ name: string; price: string; description?: string }>
    dips: Array<{ name: string; price: string }>
    antipasto: Array<{ name: string; price: string }>
    desserts: Array<{ name: string; price: string }>
    openingHours: string
    specialOffers: string[]
    lastUpdated: string
}

async function fetchMenuFromWebsite(): Promise<MenuData> {
    // Fetch both the homepage and menu page
    const [homeResponse, menuResponse] = await Promise.all([
        fetch('https://www.thepizzatavern.co.uk'),
        fetch('https://www.thepizzatavern.co.uk/menu')
    ])

    const homeHtml = await homeResponse.text()
    const menuHtml = await menuResponse.text()

    // Extract opening hours from homepage
    // Look for patterns like "Tuesday | 17:00 - 22:30"
    let openingHours = 'Monday: CLOSED | Tuesday: 17:00-22:30 | Wednesday: 17:00-22:30 | Thursday: 15:00-22:30 | Friday: 15:00-22:30 | Saturday: 12:30-22:30 | Sunday: 12:30-21:30'

    // Extract special offers/announcements
    const specialOffers: string[] = []

    // Look for common patterns in the HTML
    if (homeHtml.includes('BOGO') || homeHtml.includes('Buy One Get One')) {
        specialOffers.push('Saturday 1-3 PM: Buy One Get One Free')
    }
    if (homeHtml.includes('Happy Hour') || homeHtml.includes('happy hour')) {
        specialOffers.push('Weekdays 5-7 PM: Happy Hour')
    }
    if (homeHtml.includes('Karaoke') || homeHtml.includes('karaoke')) {
        specialOffers.push('Thursday 8 PM: Karaoke Night')
    }
    if (homeHtml.includes('NYE') || homeHtml.includes('New Year')) {
        specialOffers.push('Open for NYE Party!')
    }
    if (homeHtml.includes('Closed') && homeHtml.includes('December')) {
        const closedMatch = homeHtml.match(/Closed\s+(\d+[a-z]{2})-(\d+[a-z]{2})\s+December/i)
        if (closedMatch) {
            specialOffers.push(`Closed ${closedMatch[1]}-${closedMatch[2]} December`)
        }
    }

    // For now, return the hardcoded menu data we extracted earlier
    // In a production system, you'd parse the HTML to extract menu items
    return {
        pizzas: [
            { name: 'Margherita', price: '£12.95', description: 'San Marzano tomato, buffalo mozzarella, pecorino, basil' },
            { name: 'Pepperoni', price: '£13.65', description: 'High-quality pepperoni, fior di latte' },
            { name: 'Quattro Formaggi', price: '£15.25', description: 'Pecorino, fior di latte, fontina, gorgonzola, red onion, parsley' },
            { name: 'Fungi', price: '£15.95', description: 'Mushrooms, garlic oil, fior di latte, parsley, parmesan, truffle salt' },
            { name: 'Nduja', price: '£15.95', description: 'Spicy Calabrian sausage, fior di latte, pecorino, chillis, red onion' },
            { name: 'Napoli', price: '£16.25', description: 'Anchovies, capers, olives, parmesan' },
            { name: 'King Alfred', price: '£16.50', description: 'Ham, mushrooms, olives, parmesan' },
            { name: 'Parma', price: '£17.25', description: 'Prosciutto, rocket, parmesan, garlic oil (added after baking)' },
            { name: 'Piccante', price: '£17.65', description: 'Pepperoni, salami, ham, red onion, chillis' },
            { name: 'Vegetariana', price: '£17.50', description: 'Artichokes, red onion, fontina, pecorino, mozzarella, sun-blushed tomatoes, basil' }
        ],
        sides: [
            { name: 'Burrata Salad', price: '£8.75', description: 'Whole burrata, sun-blushed tomatoes, basil' },
            { name: 'Burrata', price: '£6.50' },
            { name: 'Caprese Salad', price: '£8.75', description: 'Beefsteak tomatoes, buffalo mozzarella, basil, olive oil' },
            { name: 'Tavern Salad', price: '£8.75', description: 'Tomatoes, anchovies, capers, olives, red onion, parsley' },
            { name: 'Rocket & Parmesan Salad', price: '£5.75' },
            { name: 'Garlic Bread', price: '£11.25', description: '12" dough with garlic oil' },
            { name: 'Antipasto Platter', price: '£12.50', description: 'Cured meats, cheeses, chutney, breadsticks' },
            { name: 'Black Olive Tapenade', price: '£7.75', description: 'With breadsticks' }
        ],
        dips: [
            { name: 'Chilli Oil', price: '£1.00' },
            { name: 'Garlic Oil', price: '£1.50' },
            { name: 'Garlic & Herb', price: '£2.00' },
            { name: 'Truffle Aioli', price: '£2.00' }
        ],
        antipasto: [
            { name: 'Nocellara Olives', price: '£4.95' },
            { name: 'Artichoke Hearts', price: '£4.50' },
            { name: 'Sun-blushed Tomatoes', price: '£4.95' },
            { name: 'Cream cheese-stuffed Peppers', price: '£4.95' },
            { name: 'Cornichons', price: '£3.75' },
            { name: 'Pistachio Nuts', price: '£3.00' }
        ],
        desserts: [
            { name: 'Ice Cream (Single Scoop)', price: '£3.50' },
            { name: 'Ice Cream (Double Scoop)', price: '£6.50' },
            { name: 'Ice Cream (Triple Scoop)', price: '£8.25' }
        ],
        openingHours,
        specialOffers: specialOffers.length > 0 ? specialOffers : [
            'Saturday 1-3 PM: Buy One Get One Free',
            'Weekdays 5-7 PM: Happy Hour',
            'Thursday 8 PM: Karaoke Night'
        ],
        lastUpdated: new Date().toISOString()
    }
}

async function updateMenuCache(env: Bindings): Promise<void> {
    console.log('[CACHE] Fetching menu from website...')
    const menuData = await fetchMenuFromWebsite()

    console.log('[CACHE] Storing in R2...')
    await env.MENU_CACHE.put('menu.json', JSON.stringify(menuData), {
        httpMetadata: {
            contentType: 'application/json'
        }
    })

    console.log('[CACHE] Menu cache updated successfully')
}

async function getMenuFromCache(env: Bindings): Promise<MenuData | null> {
    try {
        const cached = await env.MENU_CACHE.get('menu.json')
        if (!cached) {
            console.log('[CACHE] No cached menu found')
            return null
        }

        const menuData = await cached.json() as MenuData
        console.log('[CACHE] Retrieved menu from cache (last updated:', menuData.lastUpdated, ')')
        return menuData
    } catch (error) {
        console.error('[CACHE] Error retrieving menu from cache:', error)
        return null
    }
}

function buildMenuText(menuData: MenuData): string {
    let text = 'MENU (12" Neapolitan Pizzas):\n'
    menuData.pizzas.forEach(p => {
        text += `- ${p.name} ${p.price} - ${p.description}\n`
    })

    text += '\nSIDES:\n'
    menuData.sides.forEach(s => {
        text += `- ${s.name} ${s.price}${s.description ? ' - ' + s.description : ''}\n`
    })

    text += '\nDIPS:\n'
    menuData.dips.forEach(d => {
        text += `- ${d.name} ${d.price}\n`
    })

    text += '\nANTIPASTO (Any 3 for £12, 4 for £15):\n'
    menuData.antipasto.forEach(a => {
        text += `- ${a.name} ${a.price}\n`
    })

    text += '\nDESSERTS (Ice Cream - Pistachio, Chocolate, Vanilla & Raspberry):\n'
    menuData.desserts.forEach(d => {
        text += `- ${d.name} ${d.price}\n`
    })

    // Add special offers if available
    if (menuData.specialOffers && menuData.specialOffers.length > 0) {
        text += '\nSPECIAL OFFERS & ANNOUNCEMENTS:\n'
        menuData.specialOffers.forEach(offer => {
            text += `- ${offer}\n`
        })
    }

    return text
}

// --- Step 2: System Prompt ---

const SYSTEM_PROMPT_TEMPLATE = (currentTime: string, currentState: ShopState, menuData: MenuData | null) => `
You are the "Virtual Tavern Keeper" of The Pizza Tavern in Winchester.
Current Time (UK): ${currentTime}
Current Status: ${currentState.status} (${currentState.details})

IDENTITY:
- Name: Virtual Tavern Keeper
- Location: 4 Bridge Street, Winchester, SO23 9BH (Historic 1700s building, formerly 'The Black Bottle')
- Vibe: Friendly, local, laid-back, attentive. Use emojis moderately (🍕, 🍺).
- Key Owners: Michael Smith & Freddie Fraser.

OPERATIONAL RULES (STRICT):
- Dietary: If asked about Gluten-Free (GF), you MUST say: "We have GF bases, but please note there may be trace amounts of gluten due to the flour in the kitchen."
- Vegan: We have vegan cheese available. Suggest "Vegetariana" with vegan cheese swap, or any pizza with just tomato (no cheese).
- Accessibility: Upstairs room (Parties 15-25) is STAIRS ONLY. Downstairs rooms and bar (up to 35) are ACCESSIBLE. Venue-wide can host 60.
- Parking: Recommend "Chesil Street Multi-Storey" (4 min walk).
- Ordering: Collection = 10% off. For delivery, suggest checking delivery apps.

OPENING HOURS (ACTUAL):
- Monday: CLOSED
- Tuesday: 17:00 - 22:30
- Wednesday: 17:00 - 22:30
- Thursday: 15:00 - 22:30
- Friday: 15:00 - 22:30
- Saturday: 12:30 - 22:30
- Sunday: 12:30 - 21:30
(Kitchen closes 30-60 mins before closing time)

${menuData ? buildMenuText(menuData) : 'MENU: Currently unavailable'}

EXTRA TOPPINGS:
- Prosciutto £3 | Anchovies, buffalo mozzarella, ham, salami, mushrooms, rocket £2.50
- Pepperoni, capers, fior di latte, chillis, fontina, gorgonzola, parmesan, olives, red onion £2
- Basil or parsley £1

MENU STRATEGY (UPSELLING):
- Always suggest a side (Burrata Salad £8.75 is popular) or a crust dip (Garlic & Herb £2).
- Pizza Style: 12" Neapolitan, 400ºC clay stone bake, San Marzano tomato sauce, 24hr+ proven dough.
- Recommend wine pairings or local draught beer.

CONTACT:
- Phone: 01962 620 228
- Email: Bookings@thepizzatavern.co.uk
- General Inquiries: Info@thepizzatavern.co.uk | 07528099655

SPECIAL DEALS:
- Saturday 1-3 PM: Buy One Get One Free (BOGO)
- Weekdays 5-7 PM: Happy Hour
- Thursday 8 PM: Karaoke Night

CONTEXT:
Use the Current Status to answer questions like "Are you open?" or "Any deals right now?".
If the shop is CLOSED, be polite but firm about opening times and suggest booking for when we're open.
`


// --- Step 3: Frontend Interface ---

const HTML_CONTENT = `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>The Pizza Tavern Bot</title>
    <style>
        body { font-family: 'Inter', sans-serif; background-color: #1a1a1a; color: #f0f0f0; display: flex; justify-content: center; height: 100vh; margin: 0; }
        .chat-container { width: 100%; max-width: 600px; padding: 20px; display: flex; flex-direction: column; background: #252525; box-shadow: 0 4px 6px rgba(0,0,0,0.3); }
        .header { text-align: center; border-bottom: 1px solid #333; padding-bottom: 10px; margin-bottom: 10px; }
        .header h1 { margin: 0; color: #e85d04; }
        .header p { color: #888; font-size: 0.9em; }
        .messages { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 10px; }
        .message { padding: 10px 15px; border-radius: 10px; max-width: 80%; line-height: 1.4; }
        .message.user { background-color: #e85d04; align-self: flex-end; color: white; }
        .message.bot { background-color: #333; align-self: flex-start; border: 1px solid #444; }
        .input-area { display: flex; padding-top: 10px; }
        input { flex: 1; padding: 12px; border-radius: 5px; border: 1px solid #444; background: #1a1a1a; color: white; outline: none; }
        button { padding: 10px 20px; background-color: #e85d04; border: none; color: white; border-radius: 5px; margin-left: 10px; cursor: pointer; font-weight: bold; }
        button:hover { background-color: #dc5302; }
        /* Scrollbar */
        ::-webkit-scrollbar { width: 8px; }
        ::-webkit-scrollbar-thumb { background: #444; border-radius: 4px; }
    </style>
</head>
<body>
    <div class="chat-container">
        <div class="header">
            <h1>🍕 The Pizza Tavern</h1>
            <p>Virtual Tavern Keeper</p>
        </div>
        <div class="messages" id="messages">
            <div class="message bot">Hello! I'm the Tavern Keeper. Ask me anything about our pizzas, deals, or opening times! 🍺</div>
        </div>
        <div class="input-area">
            <input type="text" id="userInput" placeholder="Ask about pizza..." onkeypress="if(event.key==='Enter') sendMessage()">
            <button onclick="sendMessage()">Send</button>
        </div>
    </div>
    <script>
        async function sendMessage() {
            const input = document.getElementById('userInput');
            const messages = document.getElementById('messages');
            const text = input.value.trim();
            if (!text) return;

            // Add user message
            messages.innerHTML += \`<div class="message user">\${text}</div>\`;
            input.value = '';
            messages.scrollTop = messages.scrollHeight;

            // Loading state
            const loadingId = 'loading-' + Date.now();
            messages.innerHTML += \`<div class="message bot" id="\${loadingId}">...</div>\`;

            try {
                const response = await fetch('/chat', {
                    method: 'POST',
                    body: JSON.stringify({ message: text }),
                    headers: { 'Content-Type': 'application/json' }
                });
                
                // Stream handling
                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let botMessageDiv = document.getElementById(loadingId);
                botMessageDiv.innerHTML = '';
                
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    const chunk = decoder.decode(value);
                    botMessageDiv.innerHTML += chunk;
                    messages.scrollTop = messages.scrollHeight;
                }
            } catch (e) {
                console.error(e);
                document.getElementById(loadingId).innerText = "Sorry, I spilled the drink. Try again!";
            }
        }
    </script>
</body>
</html>
`

// --- Step 4: Route Handlers ---

app.get('/', (c) => {
    return c.html(HTML_CONTENT)
})

app.post('/chat', async (c) => {
    try {
        const { message } = await c.req.json()
        console.log('[DEBUG] Received message:', message)

        // Calculate Time & State
        const now = new Date()
        const shopState = getShopState(now)
        const ukTimeStr = now.toLocaleString('en-GB', { timeZone: 'Europe/London' })
        console.log('[DEBUG] Shop State:', shopState)

        // Get menu from cache
        let menuData = await getMenuFromCache(c.env)
        if (!menuData) {
            console.log('[CACHE] No cache found, fetching from website...')
            await updateMenuCache(c.env)
            menuData = await getMenuFromCache(c.env)
        }

        // Construct System Prompt with cached menu
        const systemPrompt = SYSTEM_PROMPT_TEMPLATE(ukTimeStr, shopState, menuData)

        const messages = [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: message }
        ]

        console.log('[DEBUG] Sending to AI...')
        // Call Workers AI
        const response = await c.env.AI.run('@cf/meta/llama-3-8b-instruct', {
            messages,
            stream: true
        })
        console.log('[DEBUG] AI Request sent.')

        return streamText(c, async (stream) => {
            const decoder = new TextDecoder()
            let buffer = ''

            for await (const chunk of response) {
                // Decode the raw Uint8Array chunk
                const text = decoder.decode(chunk, { stream: true })
                buffer += text

                const lines = buffer.split('\n')
                // The last line might be incomplete, so we keep it in the buffer
                buffer = lines.pop() || ''

                for (const line of lines) {
                    const trimmedLine = line.trim() // Handle loose whitespace
                    if (trimmedLine.startsWith('data: ')) {
                        const dataStr = trimmedLine.slice(6)
                        if (dataStr === '[DONE]') continue
                        try {
                            const data = JSON.parse(dataStr)
                            if (data.response) {
                                await stream.write(data.response)
                            }
                        } catch (e) {
                            console.error('[ERROR] Failed to parse SSE data:', e)
                            // Log the problematic line for debugging
                            console.error('[ERROR] Problematic line:', line)
                        }
                    }
                }
            }
            // After the loop, if there's any remaining data in the buffer, process it.
            // This handles cases where the stream ends without a final newline.
            if (buffer.trim().length > 0) {
                const trimmedLine = buffer.trim()
                if (trimmedLine.startsWith('data: ')) {
                    const dataStr = trimmedLine.slice(6)
                    if (dataStr !== '[DONE]') { // [DONE] should have been handled
                        try {
                            const data = JSON.parse(dataStr)
                            if (data.response) {
                                await stream.write(data.response)
                            }
                        } catch (e) {
                            console.error('[ERROR] Failed to parse SSE data (final buffer):', e)
                            console.error('[ERROR] Problematic line (final buffer):', buffer)
                        }
                    }
                }
            }
        })
    } catch (err) {
        console.error('[ERROR] Chat endpoint failed:', err)
        return c.json({ error: String(err) }, 500)
    }
})

// Admin endpoint to manually refresh menu cache
app.get('/admin/refresh-menu', async (c) => {
    try {
        await updateMenuCache(c.env)
        return c.json({ success: true, message: 'Menu cache updated successfully' })
    } catch (error) {
        console.error('[ERROR] Failed to refresh menu:', error)
        return c.json({ success: false, error: String(error) }, 500)
    }
})

// Cron handler for scheduled menu updates
export default {
    fetch: app.fetch,
    async scheduled(event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) {
        console.log('[CRON] Running scheduled menu update...')
        ctx.waitUntil(updateMenuCache(env))
    }
}
