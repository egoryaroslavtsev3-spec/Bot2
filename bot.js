const TelegramBot = require('node-telegram-bot-api');
const sqlite3 = require('sqlite3').verbose();
const dotenv = require('dotenv');
const express = require('express');

// Загрузка переменных окружения
dotenv.config();

// Инициализация бота
const token = process.env.BOT_TOKEN;
const bot = new TelegramBot(token, { polling: true });

// Инициализация базы данных SQLite
const db = new sqlite3.Database('./database.sqlite');

// Создание таблиц
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER UNIQUE,
      username TEXT,
      first_name TEXT,
      stars_balance INTEGER DEFAULT 0,
      total_stars_earned INTEGER DEFAULT 0,
      last_daily_bonus DATE,
      registered_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_activity DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
});

// Вспомогательные функции
function getUser(userId, username = null, firstName = null) {
  return new Promise((resolve, reject) => {
    db.get('SELECT * FROM users WHERE user_id = ?', [userId], (err, user) => {
      if (err) {
        reject(err);
        return;
      }
      
      if (!user) {
        // Создаем нового пользователя с бонусом 100 звёзд
        db.run(
          'INSERT INTO users (user_id, username, first_name, stars_balance, total_stars_earned) VALUES (?, ?, ?, ?, ?)',
          [userId, username, firstName, 100, 100],
          function(err) {
            if (err) {
              reject(err);
              return;
            }
            // Получаем созданного пользователя
            db.get('SELECT * FROM users WHERE user_id = ?', [userId], (err, newUser) => {
              if (err) reject(err);
              else resolve(newUser);
            });
          }
        );
      } else {
        resolve(user);
      }
    });
  });
}

function getUserBalance(userId) {
  return new Promise((resolve, reject) => {
    db.get('SELECT stars_balance FROM users WHERE user_id = ?', [userId], (err, user) => {
      if (err) reject(err);
      else resolve(user ? user.stars_balance : 0);
    });
  });
}

function addStars(userId, amount) {
  return new Promise((resolve, reject) => {
    db.run(
      'UPDATE users SET stars_balance = stars_balance + ?, total_stars_earned = total_stars_earned + ? WHERE user_id = ?',
      [amount, amount, userId],
      function(err) {
        if (err) reject(err);
        else resolve(this.changes > 0);
      }
    );
  });
}

function transferStars(fromUserId, toUserId, amount) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run('BEGIN TRANSACTION');
      
      // Проверяем баланс отправителя
      db.get('SELECT stars_balance FROM users WHERE user_id = ?', [fromUserId], (err, fromUser) => {
        if (err || !fromUser || fromUser.stars_balance < amount) {
          db.run('ROLLBACK');
          resolve(false);
          return;
        }
        
        // Снимаем звёзды у отправителя
        db.run('UPDATE users SET stars_balance = stars_balance - ? WHERE user_id = ?', [amount, fromUserId], (err) => {
          if (err) {
            db.run('ROLLBACK');
            resolve(false);
            return;
          }
          
          // Начисляем звёзды получателю
          db.run('UPDATE users SET stars_balance = stars_balance + ? WHERE user_id = ?', [amount, toUserId], (err) => {
            if (err) {
              db.run('ROLLBACK');
              resolve(false);
              return;
            }
            
            db.run('COMMIT', (err) => {
              if (err) resolve(false);
              else resolve(true);
            });
          });
        });
      });
    });
  });
}

function updateActivity(userId) {
  db.run('UPDATE users SET last_activity = CURRENT_TIMESTAMP WHERE user_id = ?', [userId]);
}

// Клавиатуры
const mainKeyboard = {
  inline_keyboard: [
    [
      { text: '⭐ Мой баланс', callback_data: 'balance' },
      { text: '💫 Перевести звёзды', callback_data: 'transfer' }
    ],
    [
      { text: '💰 Купить звёзды', callback_data: 'buy_stars' },
      { text: '📊 Статистика', callback_data: 'stats' }
    ],
    [
      { text: '🎁 Ежедневный бонус', callback_data: 'daily_bonus' },
      { text: '❓ Помощь', callback_data: 'help' }
    ]
  ]
};

const supportKeyboard = {
  inline_keyboard: [
    [{ text: '⭐ Поддержать 15 звёзд', callback_data: 'donate_15' }],
    [{ text: '✨ Поддержать 50 звёзд', callback_data: 'donate_50' }],
    [{ text: '🌟 Поддержать 100 звёзд', callback_data: 'donate_100' }],
    [{ text: '🔙 Назад', callback_data: 'back_to_menu' }]
  ]
};

const buyStarsKeyboard = {
  inline_keyboard: [
    [{ text: '⭐ 15 звёзд - 15 XTR', callback_data: 'buy_15' }],
    [{ text: '✨ 50 звёзд - 45 XTR', callback_data: 'buy_50' }],
    [{ text: '🌟 100 звёзд - 85 XTR', callback_data: 'buy_100' }],
    [{ text: '🔙 Назад', callback_data: 'back_to_menu' }]
  ]
};

// Состояния пользователей (для FSM)
const userStates = {};

// Обработчик команды /start
bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const username = msg.from.username;
  const firstName = msg.from.first_name;
  
  try {
    const user = await getUser(userId, username, firstName);
    
    const welcomeText = `
👋 Привет, ${firstName}!

Я умный бот с внутренней валютой ⭐ Звёзды.

Твой текущий баланс: ${user.stars_balance} ⭐

Что умею:
• Показывать баланс звёзд
• Переводить звёзды другим пользователям
• Покупать звёзды за Telegram Stars
• Получать ежедневные бонусы
• Поддерживать разработчика
    `;
    
    await bot.sendMessage(chatId, welcomeText, {
      reply_markup: mainKeyboard
    });
    
    updateActivity(userId);
  } catch (error) {
    console.error('Error in /start:', error);
    await bot.sendMessage(chatId, '❌ Произошла ошибка. Попробуйте позже.');
  }
});

// Обработчик команды /help
bot.onText(/\/help/, async (msg) => {
  const chatId = msg.chat.id;
  
  const helpText = `
📚 Доступные команды:

/start - Главное меню
/balance - Мой баланс
/transfer - Перевести звёзды
/stats - Статистика
/daily - Ежедневный бонус
/support - Поддержать проект

Используй кнопки меню для навигации!
  `;
  
  await bot.sendMessage(chatId, helpText);
});

// Обработчик команды /balance
bot.onText(/\/balance/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  
  try {
    const balance = await getUserBalance(userId);
    await bot.sendMessage(chatId, `💰 Твой баланс: ${balance} ⭐`);
  } catch (error) {
    console.error('Error in /balance:', error);
    await bot.sendMessage(chatId, '❌ Ошибка при получении баланса');
  }
});

// Обработчик команды /transfer
bot.onText(/\/transfer/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  
  userStates[userId] = { state: 'AWAITING_USER_ID' };
  
  await bot.sendMessage(chatId, 
    '📤 Введите ID пользователя, которому хотите перевести звёзды:\n\n(ID можно узнать в @userinfobot)',
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Отмена', callback_data: 'cancel_transfer' }]
        ]
      }
    }
  );
});

// Обработчик текстовых сообщений (для FSM)
bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text;
  
  // Игнорируем команды
  if (text.startsWith('/')) return;
  
  const state = userStates[userId];
  
  if (!state) return;
  
  try {
    if (state.state === 'AWAITING_USER_ID') {
      const targetUserId = parseInt(text);
      
      if (isNaN(targetUserId)) {
        await bot.sendMessage(chatId, '❌ Пожалуйста, введите корректный ID (только цифры)');
        return;
      }
      
      userStates[userId] = {
        state: 'AWAITING_AMOUNT',
        targetUserId: targetUserId
      };
      
      await bot.sendMessage(chatId, '💫 Введите количество звёзд для перевода:');
      
    } else if (state.state === 'AWAITING_AMOUNT') {
      const amount = parseInt(text);
      
      if (isNaN(amount) || amount <= 0) {
        await bot.sendMessage(chatId, '❌ Пожалуйста, введите корректную положительную сумму');
        return;
      }
      
      const currentBalance = await getUserBalance(userId);
      
      if (currentBalance < amount) {
        await bot.sendMessage(chatId, `❌ Недостаточно звёзд! Твой баланс: ${currentBalance} ⭐`);
        delete userStates[userId];
        return;
      }
      
      if (userId === state.targetUserId) {
        await bot.sendMessage(chatId, '❌ Нельзя перевести звёзды самому себе!');
        delete userStates[userId];
        return;
      }
      
      const success = await transferStars(userId, state.targetUserId, amount);
      
      if (success) {
        const newBalance = await getUserBalance(userId);
        await bot.sendMessage(chatId, 
          `✅ Перевод выполнен успешно!\nПереведено: ${amount} ⭐\nТвой новый баланс: ${newBalance} ⭐`
        );
        
        // Уведомление получателя
        try {
          await bot.sendMessage(
            state.targetUserId,
            `🎉 Вам перевели ${amount} ⭐ от пользователя ${msg.from.first_name}!`
          );
        } catch (e) {
          // Получатель заблокировал бота или не начал диалог
        }
      } else {
        await bot.sendMessage(chatId, '❌ Ошибка при переводе. Проверьте ID получателя.');
      }
      
      delete userStates[userId];
    }
  } catch (error) {
    console.error('Error in message handler:', error);
    await bot.sendMessage(chatId, '❌ Произошла ошибка');
    delete userStates[userId];
  }
});

// Обработчик callback-запросов (кнопки)
bot.on('callback_query', async (query) => {
  const chatId = query.message.chat.id;
  const userId = query.from.id;
  const data = query.data;
  
  try {
    switch (data) {
      case 'balance':
        const balance = await getUserBalance(userId);
        await bot.editMessageText(`💰 Твой баланс: ${balance} ⭐`, {
          chat_id: chatId,
          message_id: query.message.message_id,
          reply_markup: mainKeyboard
        });
        break;
        
      case 'transfer':
        userStates[userId] = { state: 'AWAITING_USER_ID' };
        await bot.editMessageText(
          '📤 Введите ID пользователя, которому хотите перевести звёзды:\n\n(ID можно узнать в @userinfobot)',
          {
            chat_id: chatId,
            message_id: query.message.message_id,
            reply_markup: {
              inline_keyboard: [
                [{ text: '🔙 Отмена', callback_data: 'back_to_menu' }]
              ]
            }
          }
        );
        break;
        
      case 'buy_stars':
        await bot.editMessageText(
          '💎 Купить звёзды за Telegram Stars:\n\nВыберите пакет:',
          {
            chat_id: chatId,
            message_id: query.message.message_id,
            reply_markup: buyStarsKeyboard
          }
        );
        break;
        
      case 'buy_15':
      case 'buy_50':
      case 'buy_100':
        const starsMap = {
          'buy_15': { stars: 15, price: 15 },
          'buy_50': { stars: 50, price: 45 },
          'buy_100': { stars: 100, price: 85 }
        };
        
        const { stars, price } = starsMap[data];
        
        // Отправка инвойса (для Telegram Stars)
        await bot.sendInvoice(
          chatId,
          `Покупка ${stars} звёзд`,
          `Пополнение баланса на ${stars} внутренних звёзд`,
          `stars_purchase_${stars}`,
          '',  // provider_token (пусто для Telegram Stars)
          'XTR',  // валюта
          [{ label: `⭐ ${stars} звёзд`, amount: price }]
        );
        break;
        
      case 'stats':
        // Получаем статистику
        db.get('SELECT COUNT(*) as total_users, SUM(total_stars_earned) as total_stars FROM users', (err, result) => {
          if (err) {
            console.error(err);
            return;
          }
          
          const totalUsers = result.total_users || 0;
          const totalStars = result.total_stars || 0;
          
          bot.editMessageText(
            `📊 Статистика бота:\n\n👥 Всего пользователей: ${totalUsers}\n💫 Всего выдано звёзд: ${totalStars} ⭐`,
            {
              chat_id: chatId,
              message_id: query.message.message_id,
              reply_markup: mainKeyboard
            }
          );
        });
        break;
        
      case 'daily_bonus':
        const bonusAmount = 10;
        
        // Проверяем, получал ли пользователь бонус сегодня
        db.get('SELECT last_daily_bonus FROM users WHERE user_id = ?', [userId], async (err, user) => {
          if (err) {
            console.error(err);
            return;
          }
          
          const today = new Date().toDateString();
          const lastBonus = user?.last_daily_bonus ? new Date(user.last_daily_bonus).toDateString() : null;
          
          if (lastBonus === today) {
            await bot.answerCallbackQuery(query.id, { text: '❌ Вы уже получили бонус сегодня!', show_alert: true });
            return;
          }
          
          const success = await addStars(userId, bonusAmount);
          
          if (success) {
            db.run('UPDATE users SET last_daily_bonus = CURRENT_DATE WHERE user_id = ?', [userId]);
            const newBalance = await getUserBalance(userId);
            
            await bot.editMessageText(
              `🎁 Ежедневный бонус получен!\n+${bonusAmount} ⭐ зачислено на баланс\nТекущий баланс: ${newBalance} ⭐`,
              {
                chat_id: chatId,
                message_id: query.message.message_id,
                reply_markup: mainKeyboard
              }
            );
          }
        });
        break;
        
      case 'help':
        const helpText = `
❓ Помощь по боту:

⭐ Звёзды - внутренняя валюта бота
💫 Их можно зарабатывать и тратить
📤 Переводить другим пользователям
💰 Покупать за Telegram Stars
🎁 Получать ежедневные бонусы

По всем вопросам: @username
        `;
        
        await bot.editMessageText(helpText, {
          chat_id: chatId,
          message_id: query.message.message_id,
          reply_markup: {
            inline_keyboard: [
              [{ text: '⭐ Поддержать', callback_data: 'support' }],
              [{ text: '🔙 Назад', callback_data: 'back_to_menu' }]
            ]
          }
        });
        break;
        
      case 'support':
        await bot.editMessageText(
          '🤝 Поддержите развитие бота!\n\nВыберите сумму поддержки:',
          {
            chat_id: chatId,
            message_id: query.message.message_id,
            reply_markup: supportKeyboard
          }
        );
        break;
        
      case 'donate_15':
      case 'donate_50':
      case 'donate_100':
        const donateMap = {
          'donate_15': 15,
          'donate_50': 50,
          'donate_100': 100
        };
        
        const donateAmount = donateMap[data];
        const developerId = parseInt(process.env.DEVELOPER_ID);
        
        const currentBalance = await getUserBalance(userId);
        
        if (currentBalance < donateAmount) {
          await bot.answerCallbackQuery(query.id, { 
            text: `❌ Недостаточно звёзд! Баланс: ${currentBalance} ⭐`, 
            show_alert: true 
          });
          return;
        }
        
        const success = await transferStars(userId, developerId, donateAmount);
        
        if (success) {
          await bot.editMessageText(
            `🙏 Спасибо за поддержку!\nПереведено: ${donateAmount} ⭐ разработчику`,
            {
              chat_id: chatId,
              message_id: query.message.message_id,
              reply_markup: mainKeyboard
            }
          );
        }
        break;
        
      case 'cancel_transfer':
      case 'back_to_menu':
        delete userStates[userId];
        const userBalance = await getUserBalance(userId);
        await bot.editMessageText(
          `🏠 Главное меню\n\nТвой баланс: ${userBalance} ⭐`,
          {
            chat_id: chatId,
            message_id: query.message.message_id,
            reply_markup: mainKeyboard
          }
        );
        break;
    }
    
    await bot.answerCallbackQuery(query.id);
    updateActivity(userId);
    
  } catch (error) {
    console.error('Error in callback query:', error);
    await bot.answerCallbackQuery(query.id, { text: '❌ Произошла ошибка' });
  }
});

// Обработчик успешных платежей
bot.on('successful_payment', async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const payload = msg.successful_payment.invoice_payload;
  const starsAmount = parseInt(payload.split('_').pop());
  
  try {
    const success = await addStars(userId, starsAmount);
    
    if (success) {
      const newBalance = await getUserBalance(userId);
      await bot.sendMessage(
        chatId,
        `✅ Оплата прошла успешно!\nВам начислено: ${starsAmount} ⭐\nНовый баланс: ${newBalance} ⭐`
      );
    } else {
      await bot.sendMessage(chatId, '❌ Ошибка при начислении звёзд. Обратитесь в поддержку.');
    }
  } catch (error) {
    console.error('Error in successful_payment:', error);
    await bot.sendMessage(chatId, '❌ Ошибка при обработке платежа');
  }
});

// Запуск веб-сервера (для мониторинга)
const app = express();
const port = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.send('Бот работает!');
});

app.listen(port, () => {
  console.log(`Веб-сервер запущен на порту ${port}`);
});

console.log('Бот запущен...');