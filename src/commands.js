
import os
import random
import sqlite3
from telegram import Update
from telegram.ext import (
    Application, CommandHandler, MessageHandler,
    ConversationHandler, ContextTypes, filters
)

TOKEN = os.getenv("BOT_TOKEN")
ADMIN_IDS = [
    int(x) for x in os.getenv("ADMIN_IDS", "").split(",") if x.strip()
]
DB = os.getenv("DB_PATH", "cards.db")

PHOTO, NAME, ANIME, RARITY = range(4)


def connect():
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    return con


def setup():
    with connect() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS cards (
            id INTEGER PRIMARY KEY,
            file_id TEXT NOT NULL,
            name TEXT NOT NULL,
            anime TEXT NOT NULL,
            rarity TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS groups_data (
            chat_id INTEGER PRIMARY KEY,
            msg_count INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS active_drops (
            chat_id INTEGER PRIMARY KEY,
            card_id INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS collection (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            username TEXT,
            card_id INTEGER NOT NULL,
            chat_id INTEGER NOT NULL
        );
        """)


def is_admin(user_id):
    return user_id in ADMIN_IDS


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text(
        "Welcome to Anime Card Bot! 🎴\n\n"
        "/collection - Your cards\n"
        "/top - Top collectors\n"
        "/check - Check your cards\n"
        "/id - Show your Telegram ID"
    )


async def show_id(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text(
        f"Your Telegram ID: {update.effective_user.id}"
    )


# ADD CARD SYSTEM

async def add_start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if update.effective_chat.type != "private":
        await update.message.reply_text(
            "Please add cards in the bot's private chat."
        )
        return ConversationHandler.END

    if not is_admin(update.effective_user.id):
        await update.message.reply_text("⛔ Admin only.")
        return ConversationHandler.END

    await update.message.reply_text(
        "📸 Send the Anime Character photo."
    )
    return PHOTO


async def get_photo(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not update.message.photo:
        await update.message.reply_text("Please send a photo.")
        return PHOTO

    context.user_data["file_id"] = update.message.photo[-1].file_id
    await update.message.reply_text("🫧 Enter Character Name:")
    return NAME


async def get_name(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data["name"] = update.message.text.strip()
    await update.message.reply_text("🏖️ Enter Anime Name:")
    return ANIME


async def get_anime(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data["anime"] = update.message.text.strip()
    await update.message.reply_text(
        "🔵 Enter Rarity:\n"
        "Common / Rare / Epic / Legendary / Mythic"
    )
    return RARITY


async def get_rarity(update: Update, context: ContextTypes.DEFAULT_TYPE):
    rarity = update.message.text.strip().title()
    allowed = ["Common", "Rare", "Epic", "Legendary", "Mythic"]

    if rarity not in allowed:
        await update.message.reply_text(
            "Choose: Common, Rare, Epic, Legendary or Mythic."
        )
        return RARITY

    with connect() as db:
        next_id = max(
            db.execute("SELECT COALESCE(MAX(id), 4017) FROM cards").fetchone()[0] + 1,
            4018
        )
        db.execute(
            "INSERT INTO cards (id, file_id, name, anime, rarity) "
            "VALUES (?, ?, ?, ?, ?)",
            (
                next_id,
                context.user_data["file_id"],
                context.user_data["name"],
                context.user_data["anime"],
                rarity
            )
        )

    await update.message.reply_text(
        "✅ Card added successfully!\n\n"
        f"🫧 Name: {context.user_data['name']}\n"
        f"🆔 Card ID: {next_id}\n"
        f"🔵 Rarity: {rarity}\n"
        f"🏖️ Anime: {context.user_data['anime']}"
    )
    context.user_data.clear()
    return ConversationHandler.END


async def cancel(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data.clear()
    await update.message.reply_text("❌ Cancelled.")
    return ConversationHandler.END


# GROUP MESSAGE COUNTER AND DROP

async def count_messages(update: Update, context: ContextTypes.DEFAULT_TYPE):
    message = update.message

    if not message or not message.from_user:
        return

    if message.from_user.is_bot:
        return

    chat_id = message.chat_id

    with connect() as db:
        active = db.execute(
            "SELECT card_id FROM active_drops WHERE chat_id=?",
            (chat_id,)
        ).fetchone()

        # Wait until the current card is claimed
        if active:
            return

        db.execute(
            "INSERT OR IGNORE INTO groups_data (chat_id, msg_count) VALUES (?, 0)",
            (chat_id,)
        )
        db.execute(
            "UPDATE groups_data SET msg_count = msg_count + 1 WHERE chat_id=?",
            (chat_id,)
        )

        count = db.execute(
            "SELECT msg_count FROM groups_data WHERE chat_id=?",
            (chat_id,)
        ).fetchone()["msg_count"]

        if count < 50:
            return

        cards = db.execute(
            "SELECT id, file_id FROM cards"
        ).fetchall()

        if not cards:
            return

        card = random.choice(cards)

        db.execute(
            "INSERT OR REPLACE INTO active_drops (chat_id, card_id) VALUES (?, ?)",
            (chat_id, card["id"])
        )
        db.execute(
            "UPDATE groups_data SET msg_count=0 WHERE chat_id=?",
            (chat_id,)
        )

    # Only the photo is shown. No name or details.
    await context.bot.send_photo(
        chat_id=chat_id,
        photo=card["file_id"]
    )


# CLAIM CARD

async def kauk(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not context.args:
        await update.message.reply_text(
            "Usage: /kauk Anime Character Name"
        )
        return

    chat_id = update.effective_chat.id
    user = update.effective_user
    name = " ".join(context.args).strip()

    with connect() as db:
        active = db.execute(
            "SELECT card_id FROM active_drops WHERE chat_id=?",
            (chat_id,)
        ).fetchone()

        if not active:
            await update.message.reply_text("❌ No character is available!")
            return

        card = db.execute(
            "SELECT * FROM cards WHERE id=?",
            (active["card_id"],)
        ).fetchone()

        if card["name"].casefold() != name.casefold():
            await update.message.reply_text("❌ Wrong Character Name!")
            return

        # Claim only once
        db.execute(
            "INSERT INTO collection (user_id, username, card_id, chat_id) "
            "VALUES (?, ?, ?, ?)",
            (
                user.id,
                user.username or user.first_name,
                card["id"],
                chat_id
            )
        )

        db.execute(
            "DELETE FROM active_drops WHERE chat_id=?",
            (chat_id,)
        )

        owned = db.execute(
            """
            SELECT COUNT(*) FROM collection c
            JOIN cards ca ON ca.id=c.card_id
            WHERE c.user_id=? AND ca.anime=?
            """,
            (user.id, card["anime"])
        ).fetchone()[0]

        total = db.execute(
            "SELECT COUNT(*) FROM cards WHERE anime=?",
            (card["anime"],)
        ).fetchone()[0]

    username = (
        "@" + user.username if user.username
        else user.first_name
    )

    await update.message.reply_text(
        f"🪷 {username}, ʏᴏᴜ ɢᴏᴛ ᴀ ɴᴇᴡ ᴄʜᴀʀᴀᴄᴛᴇʀ!\n\n"
        f"🫧 Nᴀᴍᴇ: {card['name']} | 🆔\n"
        f"`{card['id']}`\n\n"
        f"🔵 𝙍𝘼𝙍𝙄𝙏𝙔: {card['rarity']}\n"
        f"🏖️ Aɴɪᴍᴇ: {card['anime']} ({owned}/{total})\n\n"
        "❄️ ᴄʜᴇᴄᴋ ʏᴏᴜʀ /collection",
        parse_mode="Markdown"
    )


# COLLECTION

async def collection(update: Update, context: ContextTypes.DEFAULT_TYPE):
    with connect() as db:
        cards = db.execute(
            """
            SELECT ca.*, c.username FROM collection c
            JOIN cards ca ON ca.id=c.card_id
            WHERE c.user_id=?
            ORDER BY c.id DESC LIMIT 20
            """,
            (update.effective_user.id,)
        ).fetchall()

    if not cards:
        await update.message.reply_text("You don't have any cards yet! 🎴")
        return

    for card in cards:
        await update.message.reply_photo(
            photo=card["file_id"],
            caption=(
                f"🫧 Name: {card['name']}\n"
                f"🆔 Card ID: {card['id']}\n"
                f"🔵 Rarity: {card['rarity']}\n"
                f"🏖️ Anime: {card['anime']}"
            )
        )


# CHECK

async def check(update: Update, context: ContextTypes.DEFAULT_TYPE):
    with connect() as db:
        total = db.execute(
            "SELECT COUNT(*) FROM collection WHERE user_id=?",
            (update.effective_user.id,)
        ).fetchone()[0]

    await update.message.reply_text(
        f"🎴 Your total cards: {total}"
    )


# TOP COLLECTORS

async def top(update: Update, context: ContextTypes.DEFAULT_TYPE):
    with connect() as db:
        users = db.execute(
            """
            SELECT user_id, username, COUNT(*) AS total
            FROM collection
            GROUP BY user_id
            ORDER BY total DESC LIMIT 10
            """
        ).fetchall()

    if not users:
        await update.message.reply_text("No collectors yet!")
        return

    result = "🏆 TOP CARD COLLECTORS\n\n"
    for i, user in enumerate(users, 1):
        result += (
            f"{i}. {user['username'] or user['user_id']} "
            f"— {user['total']} Cards\n"
        )

    await update.message.reply_text(result)


def main():
    if not TOKEN:
        raise RuntimeError("BOT_TOKEN environment variable is missing.")

    setup()

    app = Application.builder().token(TOKEN).build()

    add_conversation = ConversationHandler(
        entry_points=[CommandHandler("add", add_start)],
        states={
            PHOTO: [MessageHandler(filters.PHOTO, get_photo)],
            NAME: [MessageHandler(filters.TEXT & ~filters.COMMAND, get_name)],
            ANIME: [MessageHandler(filters.TEXT & ~filters.COMMAND, get_anime)],
            RARITY: [MessageHandler(filters.TEXT & ~filters.COMMAND, get_rarity)],
        },
        fallbacks=[CommandHandler("cancel", cancel)],
    )

    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("id", show_id))
    app.add_handler(add_conversation)
    app.add_handler(CommandHandler("kauk", kauk))
    app.add_handler(CommandHandler("collection", collection))
    app.add_handler(CommandHandler("check", check))
    app.add_handler(CommandHandler("top", top))

    # Count ordinary messages in groups, not commands.
    app.add_handler(
        MessageHandler(
            filters.ChatType.GROUPS & ~filters.COMMAND,
            count_messages
        )
    )

    print("Anime Card Bot is running...")
    app.run_polling()


if __name__ == "__main__":
    main()
