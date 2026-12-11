/**
 * Excel import of the master data (specialties, doctors, services & prices).
 * The template and the check are open to whoever manages prices; each sheet that has rows
 * also needs the permission of its own data (checked by the service).
 */
const express = require('express');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission } = require('../middleware/rbac');
const dataImport = require('../modules/data-import/data-import.service');
const { wrap } = require('./helpers');

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const upload = express.raw({ type: [XLSX, 'application/octet-stream'], limit: '4mb' });
const fileName = (req) => {
  const raw = req.get('x-file-name') || '';
  try { return decodeURIComponent(raw); } catch { return raw; }
};

function registerDataImportRoutes(r) {
  r.get('/data-import/template', authenticate, requirePermission('settings:prices'), wrap(async (req, res) => {
    const withData = req.query.withData === '1';
    const buf = await dataImport.buildTemplate(req.user, { withData });
    const name = withData ? 'hospital-data.xlsx' : 'hospital-data-template.xlsx';
    res.setHeader('Content-Type', XLSX);
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  }));
  r.post('/data-import/preview', authenticate, requirePermission('settings:prices'), upload, wrap(async (req, res) => {
    res.json(await dataImport.preview(req.body, req.user));
  }));
  r.post('/data-import/commit', authenticate, requirePermission('settings:prices'), upload, wrap(async (req, res) => {
    res.json(await dataImport.commit(req.body, req.user, { fileName: fileName(req) }));
  }));
}

module.exports = { registerDataImportRoutes };
