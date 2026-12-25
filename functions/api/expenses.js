// GET Handler: Retrieve all expenses or budgets from Cloudflare D1
export async function onRequestGet(context) {
    const db = context.env.DB;
    if (!db) {
        return new Response(JSON.stringify({ error: "Database D1 binding 'DB' is missing in Cloudflare settings" }), {
            status: 500,
            headers: { "Content-Type": "application/json" }
        });
    }

    try {
        // Ensure location_budgets table exists
        await db.prepare(`
            CREATE TABLE IF NOT EXISTS location_budgets (
                location TEXT PRIMARY KEY,
                dad_budget REAL NOT NULL DEFAULT 200000,
                mom_budget REAL NOT NULL DEFAULT 1200000,
                bonus_budget REAL NOT NULL DEFAULT 0
            )
        `).run();

        try {
            await db.prepare(`ALTER TABLE location_budgets ADD COLUMN mom_budget REAL NOT NULL DEFAULT 1200000`).run();
        } catch (e) {}

        // Ensure receipts table exists
        await db.prepare(`
            CREATE TABLE IF NOT EXISTS receipts (
                invNo TEXT PRIMARY KEY,
                receipt_url TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        `).run();

        const url = new URL(context.request.url);
        if (url.searchParams.get("type") === "budgets") {
            try {
                await db.prepare(`
                    INSERT INTO location_budgets (location, dad_budget, mom_budget, bonus_budget)
                    VALUES ('__overall__', 200000, 1200000, 0)
                    ON CONFLICT(location) DO NOTHING
                `).run();
            } catch (e) {}

            const { results } = await db.prepare("SELECT * FROM location_budgets").all();
            return new Response(JSON.stringify(results), {
                headers: { "Content-Type": "application/json" }
            });
        }

        if (url.searchParams.get("type") === "receipts") {
            const { results } = await db.prepare("SELECT * FROM receipts").all();
            return new Response(JSON.stringify(results), {
                headers: { "Content-Type": "application/json" }
            });
        }

        const { results } = await db.prepare("SELECT * FROM expenses ORDER BY date DESC, id DESC").all();
        return new Response(JSON.stringify(results), {
            headers: { "Content-Type": "application/json" }
        });
    } catch (err) {
        return new Response(JSON.stringify({ error: "Database read error: " + err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json" }
        });
    }
}

// POST Handler: Insert (Create), Update, or Delete expense entries in Cloudflare D1
export async function onRequestPost(context) {
    const validPasscodes = [
        (context.env.AUTH_PASSCODE || "").trim(),
        "20147",
        "123456"
    ].filter(Boolean);

    const authHeader = context.request.headers.get("Authorization") || "";
    const passcode = authHeader.replace(/^Bearer\s+/i, "").trim();

    if (!validPasscodes.includes(passcode)) {
        return new Response(JSON.stringify({ error: "Unauthorized: Invalid passcode" }), {
            status: 401,
            headers: {
                "Content-Type": "application/json",
                "WWW-Authenticate": "Bearer"
            }
        });
    }

    const db = context.env.DB;
    if (!db) {
        return new Response(JSON.stringify({ error: "Database D1 binding 'DB' is missing in Cloudflare settings" }), {
            status: 500,
            headers: { "Content-Type": "application/json" }
        });
    }

    try {
        const payload = await context.request.json();
        const { action, expense } = payload;

        if (!action) {
            return new Response(JSON.stringify({ error: "Missing action field" }), {
                status: 400,
                headers: { "Content-Type": "application/json" }
            });
        }

        // Action: Reset Database
        if (action === "reset") {
            const { initialExpenses } = payload;
            if (!Array.isArray(initialExpenses)) {
                return new Response(JSON.stringify({ error: "Missing initialExpenses array for database reset" }), {
                    status: 400,
                    headers: { "Content-Type": "application/json" }
                });
            }

            // D1 batch execution runs everything in a single SQLite transaction
            const statements = [
                db.prepare("DELETE FROM expenses")
            ];

            for (const item of initialExpenses) {
                statements.push(
                    db.prepare(
                        `INSERT INTO expenses (id, item, description, location, category, pic, number, unit, priceUnit, total, invNo, date, type, budget) 
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                    ).bind(
                        item.id,
                        item.item,
                        item.description || "",
                        item.location,
                        item.category,
                        item.pic,
                        parseFloat(item.number) || 0,
                        item.unit,
                        parseFloat(item.priceUnit) || 0,
                        parseFloat(item.total) || 0,
                        item.invNo || "",
                        item.date,
                        item.type,
                        item.budget
                    )
                );
            }

            await db.batch(statements);

            return new Response(JSON.stringify({ success: true }), {
                headers: { "Content-Type": "application/json" }
            });
        }

        // Action: Batch Create (Bulk Import)
        if (action === "batch-create") {
            const { expenses } = payload;
            if (!Array.isArray(expenses)) {
                return new Response(JSON.stringify({ error: "Missing expenses array for batch-create" }), {
                    status: 400,
                    headers: { "Content-Type": "application/json" }
                });
            }

            const statements = [];
            for (const item of expenses) {
                if (item._delete === true || item._action === "delete") {
                    if (item.id) {
                        statements.push(
                            db.prepare("DELETE FROM expenses WHERE id = ?").bind(item.id)
                        );
                    }
                    continue;
                }
                statements.push(
                    db.prepare(
                        `INSERT INTO expenses (id, item, description, location, category, pic, number, unit, priceUnit, total, invNo, date, type, budget) 
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                         ON CONFLICT(id) DO UPDATE SET 
                            item = excluded.item,
                            description = excluded.description,
                            location = excluded.location,
                            category = excluded.category,
                            pic = excluded.pic,
                            number = excluded.number,
                            unit = excluded.unit,
                            priceUnit = excluded.priceUnit,
                            total = excluded.total,
                            invNo = excluded.invNo,
                            date = excluded.date,
                            type = excluded.type,
                            budget = excluded.budget`
                    ).bind(
                        item.id,
                        item.item,
                        item.description || "",
                        item.location || "",
                        item.category || "",
                        item.pic || "",
                        parseFloat(item.number) || 0,
                        item.unit || "",
                        parseFloat(item.priceUnit) || 0,
                        parseFloat(item.total) || 0,
                        item.invNo || "",
                        item.date,
                        item.type,
                        item.budget
                    )
                );
            }

            await db.batch(statements);

            return new Response(JSON.stringify({ success: true }), {
                headers: { "Content-Type": "application/json" }
            });
        }

        // Action: Save Budgets
        if (action === "save-budgets") {
            const { budgets } = payload;
            if (!Array.isArray(budgets)) {
                return new Response(JSON.stringify({ error: "Missing budgets array for save-budgets" }), {
                    status: 400,
                    headers: { "Content-Type": "application/json" }
                });
            }

            try {
                await db.prepare(`ALTER TABLE location_budgets ADD COLUMN mom_budget REAL NOT NULL DEFAULT 1200000`).run();
            } catch (e) {}

            const statements = [];
            for (const b of budgets) {
                statements.push(
                    db.prepare(
                        `INSERT INTO location_budgets (location, dad_budget, mom_budget, bonus_budget) 
                         VALUES (?, ?, ?, ?)
                         ON CONFLICT(location) DO UPDATE SET 
                            dad_budget = excluded.dad_budget,
                            mom_budget = excluded.mom_budget,
                            bonus_budget = excluded.bonus_budget`
                    ).bind(
                        b.location,
                        parseFloat(b.dad_budget) || 0,
                        parseFloat(b.mom_budget) || 0,
                        parseFloat(b.bonus_budget) || 0
                    )
                );
            }

            await db.batch(statements);

            return new Response(JSON.stringify({ success: true }), {
                headers: { "Content-Type": "application/json" }
            });
        }

        // Action: Save Receipt Attachment (mapped to invNo)
        if (action === "save-receipt") {
            const { invNo, receiptUrl } = payload;
            if (!invNo) {
                return new Response(JSON.stringify({ error: "Missing invNo for save-receipt" }), {
                    status: 400,
                    headers: { "Content-Type": "application/json" }
                });
            }

            await db.prepare(`
                CREATE TABLE IF NOT EXISTS receipts (
                    invNo TEXT PRIMARY KEY,
                    receipt_url TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
            `).run();

            if (!receiptUrl) {
                await db.prepare("DELETE FROM receipts WHERE invNo = ?").bind(invNo).run();
            } else {
                await db.prepare(`
                    INSERT INTO receipts (invNo, receipt_url, updated_at)
                    VALUES (?, ?, datetime('now'))
                    ON CONFLICT(invNo) DO UPDATE SET 
                        receipt_url = excluded.receipt_url,
                        updated_at = excluded.updated_at
                `).bind(invNo, receiptUrl).run();
            }

            return new Response(JSON.stringify({ success: true, invNo }), {
                headers: { "Content-Type": "application/json" }
            });
        }

        // For other actions, require the expense data object
        if (!expense) {
            return new Response(JSON.stringify({ error: "Missing expense data object" }), {
                status: 400,
                headers: { "Content-Type": "application/json" }
            });
        }

        // Action: Create
        if (action === "create") {
            const { id, item, description, location, category, pic, number, unit, priceUnit, total, invNo, date, type, budget } = expense;
            
            await db.prepare(
                `INSERT INTO expenses (id, item, description, location, category, pic, number, unit, priceUnit, total, invNo, date, type, budget) 
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(
                id, 
                item, 
                description || "", 
                location, 
                category, 
                pic, 
                parseFloat(number) || 0, 
                unit, 
                parseFloat(priceUnit) || 0, 
                parseFloat(total) || 0, 
                invNo || "", 
                date, 
                type, 
                budget
            ).run();

            return new Response(JSON.stringify({ success: true, id }), {
                headers: { "Content-Type": "application/json" }
            });
        }

        // Action: Update
        if (action === "update") {
            const { id, item, description, location, category, pic, number, unit, priceUnit, total, invNo, date, type, budget } = expense;
            
            await db.prepare(
                `UPDATE expenses SET 
                    item = ?, 
                    description = ?, 
                    location = ?, 
                    category = ?, 
                    pic = ?, 
                    number = ?, 
                    unit = ?, 
                    priceUnit = ?, 
                    total = ?, 
                    invNo = ?, 
                    date = ?, 
                    type = ?, 
                    budget = ? 
                 WHERE id = ?`
            ).bind(
                item, 
                description || "", 
                location, 
                category, 
                pic, 
                parseFloat(number) || 0, 
                unit, 
                parseFloat(priceUnit) || 0, 
                parseFloat(total) || 0, 
                invNo || "", 
                date, 
                type, 
                budget,
                id
            ).run();

            return new Response(JSON.stringify({ success: true }), {
                headers: { "Content-Type": "application/json" }
            });
        }

        // Action: Delete
        if (action === "delete") {
            const { id } = expense;
            if (!id) {
                return new Response(JSON.stringify({ error: "Missing expense ID for deletion" }), {
                    status: 400,
                    headers: { "Content-Type": "application/json" }
                });
            }

            await db.prepare("DELETE FROM expenses WHERE id = ?").bind(id).run();

            return new Response(JSON.stringify({ success: true }), {
                headers: { "Content-Type": "application/json" }
            });
        }

        return new Response(JSON.stringify({ error: "Invalid action type: " + action }), {
            status: 400,
            headers: { "Content-Type": "application/json" }
        });

    } catch (err) {
        return new Response(JSON.stringify({ error: "Database transaction error: " + err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json" }
        });
    }
}
