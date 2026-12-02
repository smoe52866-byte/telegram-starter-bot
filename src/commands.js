
import os
import random
import logging
import psycopg

from telegram import Update
from telegram.ext import (
    Application,
    CommandHandler,
    ConversationHandler,
    MessageHandler,
    ContextTypes,
    filters,
)

logging.basicConfig(level=logging.INFO)

TOKEN = os.getenv("BOT_TOKEN")
DATABASE_URL = os.getenv("DATABASE_URL")
ADMIN_IDS = {
    int(x.strip())
    for x in os.getenv("ADMIN_IDS", "").split(",")
    if x.strip().isdigit()
}

PHOTO, NAME, RARITY, WORLD = range(4)


def db():
    return psycopg.connect(DATABASE_URL)


def setup_db():
    with db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS cards (
                id BIGSERIAL PRIMARY KEY,
                photo_id TEXT NOT NULL,
                name TEXT NOT NULL,
                rarity TEXT NOT NULL,
                world TEXT NOT NULL,
                owner_id BIGINT,
                owner_name TEXT
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS active_drops (
                chat_id BIGINT PRIMARY KEY,
                card_id BIGINT NOT NULL
            )
        """)


def is_admin(user_id):
    return user_id in ADMIN_IDS


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text(
        "🎴 Welcome to Anime Card Bot!\n\n"
        "/drop - Drop a card\n"
        "/kauk - Collect a card\n"
        "/collection - My cards\n"
        "/check ID - Check a card\n"
        "/top - Top 3 collectors\n"
        "/addcard - Add a card (Admin)\n"
        "/help - Help"
    )


async def help_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await start(update, context)


# Add card conversation

async def addcard_start(update, context):
    if not is_admin(update.effective_user.id):
        await update.message.reply_text("❌ Admin only!")
        return ConversationHandler.END

    await update.message.reply_text("📸 Anime Card ပုံပို့ပါ။")
    return PHOTO


async def get_photo(update, context):
    photo = update.message.photo[-1]
    context.user_data["photo_id"] = photo.file_id
    await update.message.reply_text("📝 Anime Name ရေးပါ။")
    return NAME


async def get_name(update, context):
    context.user_data["name"] = update.message.text.strip()
    await update.message.reply_text(
        "⭐ Rarity ရေးပါ။\nဥပမာ: Common, Rare, Epic, Legendary, Mythic"
    )
    return RARITY


async def get_rarity(update, context):
    context.user_data["rarity"] = update.message.text.strip()
    await update.message.reply_text("🌍 World ရေးပါ။")
    return WORLD


async def get_world(update, context):
    world = update.message.text.strip()
    data = context.user_data

    with db() as conn:
        card = conn.execute("""
            INSERT INTO cards (photo_id, name, rarity, world)
            VALUES (%s, %s, %s, %s)
            RETURNING id
        """, (
            data["photo_id"],
            data["name"],
            data["rarity"],
            world
        )).fetchone()

    await update.message.reply_text(
        f"✅ Card saved successfully!\n"
        f"🆔 ID: {card[0]}\n"
        f"🎴 Name: {data['name']}\n"
        f"⭐ Rarity: {data['rarity']}\n"
        f"🌍 World: {world}"
    )

    context.user_data.clear()
    return ConversationHandler.END


async def cancel(update, context):
    context.user_data.clear()
    await update.message.reply_text("❌ Cancelled.")
    return ConversationHandler.END


# Drop a random unowned card

async def drop(update, context):
    chat_id = update.effective_chat.id

    with db() as conn:
        card = conn.execute("""
            SELECT id, photo_id, name, rarity, world
            FROM cards
            WHERE owner_id IS NULL
            ORDER BY RANDOM()
            LIMIT 1
        """).fetchone()

        if not card:
            await update.message.reply_text(
                "😢 Available cards မရှိသေးပါ။"
            )
            return

        conn.execute("""
            INSERT INTO active_drops (chat_id, card_id)
            VALUES (%s, %s)
            ON CONFLICT (chat_id)
            DO UPDATE SET card_id = EXCLUDED.card_id
        """, (chat_id, card[0]))

    await update.message.reply_photo(
        photo=card[1],
        caption=(
            "🎴 ANIME CARD DROP!\n\n"
            f"🆔 ID: {card[0]}\n"
            f"🎭 Name: {card[2]}\n"
            f"⭐ Rarity: {card[3]}\n"
            f"🌍 World: {card[4]}\n\n"
            "ယူချင်ရင် /kauk ကိုနှိပ်ပါ။"
        )
    )


# Collect the active card

async def kauk(update, context):
    user = update.effective_user
    chat_id = update.effective_chat.id

    with db() as conn:
        card = conn.execute("""
            SELECT c.id, c.photo_id, c.name, c.rarity, c.world
            FROM active_drops d
            JOIN cards c ON c.id = d.card_id
            WHERE d.chat_id = %s AND c.owner_id IS NULL
            FOR UPDATE OF c
        """, (chat_id,)).fetchone()

        if not card:
            await update.message.reply_text(
                "❌ ယူလို့ရတဲ့ Card မရှိပါ။"
            )
            return

        result = conn.execute("""
            UPDATE cards
            SET owner_id = %s, owner_name = %s
            WHERE id = %s AND owner_id IS NULL
            RETURNING id
        """, (user.id, user.full_name, card[0])).fetchone()

        if not result:
            await update.message.reply_text("❌ ဒီ Card ကို ယူပြီးပါပြီ။")
            return

        conn.execute(
            "DELETE FROM active_drops WHERE chat_id = %s",
            (chat_id,)
        )

    await update.message.reply_text(
        f"🎉 {user.first_name} ရရှိသွားပါပြီ!\n"
        f"🎴 {card[2]}\n"
        f"🆔 ID: {card[0]}\n"
        f"⭐ {card[3]}\n"
        f"🌍 {card[4]}"
    )


# Collection

async def collection(update, context):
    user_id = update.effective_user.id

    with db() as conn:
        cards = conn.execute("""
            SELECT id, photo_id, name, rarity, world
            FROM cards
            WHERE owner_id = %s
            ORDER BY id DESC
            LIMIT 10
        """, (user_id,)).fetchall()

    if not cards:
        await update.message.reply_text("သင့်မှာ Card မရှိသေးပါ။")
        return

    await update.message.reply_text(
        f"🎴 Your Collection ({len(cards)} shown)"
    )

    for c in cards:
        await update.message.reply_photo(
            photo=c[1],
            caption=(
                f"🆔 ID: {c[0]}\n"
                f"🎭 {c[2]}\n"
                f"⭐ {c[3]}\n"
                f"🌍 {c[4]}"
            )
        )


# Check card

async def check(update, context):
    if not context.args or not context.args[0].isdigit():
        await update.message.reply_text(
            "အသုံးပြုပုံ: /check 1"
        )
        return

    card_id = int(context.args[0])

    with db() as conn:
        card = conn.execute("""
            SELECT id, photo_id, name, rarity, world, owner_name
            FROM cards WHERE id = %s
        """, (card_id,)).fetchone()

    if not card:
        await update.message.reply_text("❌ Card မတွေ့ပါ။")
        return

    owner = card[5] or "Nobody"

    await update.message.reply_photo(
        photo=card[1],
        caption=(
            f"🎴 {card[2]}\n"
            f"🆔 ID: {card[0]}\n"
            f"⭐ Rarity: {card[3]}\n"
            f"🌍 World: {card[4]}\n"
            f"👤 Owner: {owner}"
        )
    )


# Top 3 collectors

async def top(update, context):
    with db() as conn:
        rows = conn.execute("""
            SELECT owner_name, COUNT(*) AS total
            FROM cards
            WHERE owner_id IS NOT NULL
            GROUP BY owner_id, owner_name
            ORDER BY total DESC
            LIMIT 3
        """).fetchall()

    if not rows:
        await update.message.reply_text("Ranking မရှိသေးပါ။")
        return

    medals = ["🥇", "🥈", "🥉"]
    result = "🏆 TOP 3 COLLECTORS\n\n"

    for i, row in enumerate(rows):
        result += f"{medals[i]} {row[0]} — {row[1]} Cards\n"

    await update.message.reply_text(result)


def main():
    if not TOKEN or not DATABASE_URL:
        raise RuntimeError(
            "BOT_TOKEN and DATABASE_URL environment variables are required."
        )

    setup_db()

    app = Application.builder().token(TOKEN).build()

    addcard_conv = ConversationHandler(
        entry_points=[CommandHandler("addcard", addcard_start)],
        states={
            PHOTO: [MessageHandler(filters.PHOTO, get_photo)],
            NAME: [MessageHandler(filters.TEXT & ~filters.COMMAND, get_name)],
            RARITY: [MessageHandler(filters.TEXT & ~filters.COMMAND, get_rarity)],
            WORLD: [MessageHandler(filters.TEXT & ~filters.COMMAND, get_world)],
        },
        fallbacks=[CommandHandler("cancel", cancel)],
    )

    app.add_handler(addcard_conv)
    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("help", help_cmd))
    app.add_handler(CommandHandler("drop", drop))
    app.add_handler(CommandHandler("kauk", kauk))
    app.add_handler(CommandHandler("collection", collection))
    app.add_handler(CommandHandler("check", check))
    app.add_handler(CommandHandler("top", top))

    print("Anime Card Bot is running...")
    app.run_polling()


if __name__ == "__main__":
    main()
