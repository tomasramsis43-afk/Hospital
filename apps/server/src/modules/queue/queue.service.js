/** Queue Service — read model over visits for queue screens. */
const visitsService = require('../visits/visits.service');

async function getQueue(specialty, user) {
  const open = await visitsService.listOpenVisits({ specialty, limit: 200 }, user);
  return {
    specialty: specialty || null,
    waiting: open.filter(v => v.queueStatus === 'waiting'),
    called: open.filter(v => v.queueStatus === 'called'),
    inService: open.filter(v => v.queueStatus === 'in_service')
  };
}

const callNextPatient = (specialty, user) => visitsService.callNext(specialty, user);

module.exports = { getQueue, callNextPatient };
