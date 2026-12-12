/**
 * Licensed modules: the hospital reads which screens are off; the system owner (environment-only
 * account, see modules.service.js) signs in separately and turns modules on and off.
 */
const { authenticate } = require('../middleware/authenticate');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const modules = require('../modules/licensing/modules.service');
const { wrap } = require('./helpers');

function registerModulesRoutes(r) {
  r.get('/modules', authenticate, wrap(async (req, res) => {
    res.json(await modules.hospitalView());
  }));

  r.post('/owner/login', wrap(async (req, res) => {
    const { username, password } = req.body || {};
    res.json(await modules.ownerLogin(username, password));
  }));
  r.get('/owner/modules', modules.authenticateOwner, wrap(async (req, res) => {
    res.json(await modules.ownerList());
  }));
  r.put('/owner/modules', modules.authenticateOwner, wrap(async (req, res) => {
    const enabled = req.body?.enabled;
    if (!enabled || typeof enabled !== 'object' || Array.isArray(enabled)
      || Object.values(enabled).some((v) => typeof v !== 'boolean')) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات غير صحيحة: الأقسام', 400, { fields: ['enabled'] });
    }
    res.json(await modules.ownerSave(enabled, req.owner));
  }));
}

module.exports = { registerModulesRoutes };
