const express = require('express');
const auth = require('../modules/auth/auth.service');
const { authenticateRequest } = require('../middleware/auth');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const r = express.Router();

r.post('/login', async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم المستخدم وكلمة المرور مطلوبان', 400);
    }
    const user = await auth.authenticate(username, password);
    res.json({ token: auth.issueToken(user), user });
  } catch (e) { next(e); }
});

r.get('/me', authenticateRequest, (req, res) => res.json({ user: req.user }));
module.exports = r;
