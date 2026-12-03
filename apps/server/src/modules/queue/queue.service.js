/**
 * Queue Service
 * Simple facade over visits for queue display screens
 */

const visitsService = require('../visits/visits.service');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { logger } = require('../../core/logger/logger');

async function getQueue(specialty, branchId) {
  const openVisits = await visitsService.listOpenVisits({ specialty, branchId });
  return {
    specialty,
    waiting: openVisits.filter(v => v.queueStatus === 'waiting'),
    called: openVisits.filter(v => v.queueStatus === 'called'),
    inService: openVisits.filter(v => v.queueStatus === 'in_service')
  };
}

async function callNextPatient(specialty, user) {
  return visitsService.callNext(specialty, user);
}

module.exports = {
  getQueue,
  callNextPatient
};
