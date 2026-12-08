import {simpleSchedule} from './operations-simple-schedule.js';
import {visitAttendance} from './operations-visit-attendance.js';
import {completedTaskHistory} from './operations-completed-task-history.js';
import {taskPlanRead} from './operations-task-plan-read.js';
import {visitTiming} from './operations-visit-timing.js';
import {visitTasks} from './operations-visit-tasks.js';
import {visitTaskAvailability} from './operations-visit-task-availability.js';
import {AdminError} from './shared-commands.js';
import {requireOperational} from './permissions.js';
import {schedule} from './operations.js';
import {recurrenceAvailability} from './operations-schedule-recurrence.js';
import {scheduleSources} from './operations-schedule-sources.js';
import {scheduleVisit} from './operations-schedule-visit.js';
import {visitDetail} from './operations-visit-detail.js';
import {scheduleCommandAvailability} from './operations-schedule-commands.js';
import {visitActionAvailability} from './operations-visit-actions.js';
import {productionOperationsEnvironment,hostedOperationsWritesEnabled} from './production-capabilities.js';
import {visitReport} from './operations-visit-report.js';

// Caller must authenticate each request using the canonical session verifier.
// Availability is informational only; writes still require their own admission and RPC authorization.
export async function readOperations(current, request, fetcher, env = {}) {
  if(request.method!=='GET')throw new AdminError(405,'invalid_request','Use a read request.');
  if(request.headers.get('x-ech-schedule-actor')!==current.principal.id
    || request.headers.get('x-ech-schedule-role')!==current.principal.operationalRole)
    throw new AdminError(409,'conflict','Account access changed. Reload the workspace.');
  requireOperational(current.member);
  const parameters=new URL(request.url).searchParams;
  if(parameters.has('simpleSchedule')){
    if(parameters.size!==3||parameters.get('simpleSchedule')!=='1'||parameters.getAll('from').length!==1||parameters.getAll('to').length!==1)throw new AdminError(400,'invalid_request','Choose a schedule window.');
    return simpleSchedule(current,'list',{from:parameters.get('from'),to:parameters.get('to')},env,fetcher);
  }
  if(parameters.has('attendance')) {
    if(env.ECH_FICTIONAL_VISIT_ATTENDANCE !== true) throw new AdminError(405,'disabled','Visit attendance is not enabled.');
    const visitId=parameters.get('attendance'), revision=Number(parameters.get('revision'));
    if(parameters.size!==2 || String(revision)!==parameters.get('revision'))
      throw new AdminError(400,'invalid_request','Choose a current visit.');
    return visitAttendance(current,{visitId,revision},'read',fetcher);
  }
  if(parameters.has('visitTaskAvailability')) {
    if(parameters.size!==1 || parameters.getAll('visitTaskAvailability').length!==1 || parameters.get('visitTaskAvailability')!=='1')
      throw new AdminError(400,'invalid_request','Choose current visit task access.');
    const effective=productionOperationsEnvironment(env);
    if(!hostedOperationsWritesEnabled(env))effective.ECH_VISIT_TASKS_ENABLED=false;
    return visitTaskAvailability(current,effective,{timing:request.headers.get('x-ech-task-features')==='1'});
  }
  if(parameters.has('completedTaskHistory'))return completedTaskHistory(current,parameters,productionOperationsEnvironment(env),fetcher);
  if(parameters.has('taskPlan'))return taskPlanRead(current,parameters,productionOperationsEnvironment(env),fetcher);
  if(parameters.has('visitTiming'))return visitTiming(current,parameters,productionOperationsEnvironment(env),fetcher);
  if(parameters.has('visitTasks'))return visitTasks(current,'GET',parameters,null,productionOperationsEnvironment(env),fetcher);
  if(parameters.has('commands')) {
    if(parameters.size!==1 || parameters.getAll('commands').length!==1 || parameters.get('commands')!=='1')
      throw new AdminError(400,'invalid_request','Choose current visit commands.');
    const effective=productionOperationsEnvironment(env);
    if(!hostedOperationsWritesEnabled(env)) effective.ECH_LOCAL_VISIT_ACTIONS=false;
    return visitActionAvailability(current,effective,{noteEventTime:request.headers.get('x-ech-visit-features')==='1'});
  }
  if(parameters.has('scheduling')) {
    if(parameters.size!==1 || parameters.getAll('scheduling').length!==1 || parameters.get('scheduling')!=='1')
      throw new AdminError(400,'invalid_request','Choose current schedule commands.');
    const effective=productionOperationsEnvironment(env);
    if(!hostedOperationsWritesEnabled(env)) effective.ECH_LOCAL_SCHEDULE_COMMANDS=false;
    return scheduleCommandAvailability(current,effective);
  }
  if(parameters.has('scheduleRecurrence')) {
    if(parameters.size!==1 || parameters.getAll('scheduleRecurrence').length!==1 || parameters.get('scheduleRecurrence')!=='1')
      throw new AdminError(400,'invalid_request','Choose current recurring schedule commands.');
    const effective=productionOperationsEnvironment(env);
    if(!hostedOperationsWritesEnabled(env)) effective.ECH_LOCAL_SCHEDULE_RECURRENCE=false;
    return recurrenceAvailability(current,effective);
  }
  if(parameters.has('scheduleSources'))return scheduleSources(current,parameters,fetcher);
  if(parameters.has('scheduleVisit'))return scheduleVisit(current,parameters,fetcher);
  if(parameters.has('visit'))return visitDetail(current,parameters,fetcher);
  if(parameters.has('report'))return visitReport(current,parameters,fetcher,{historyDiscovery:request.headers.get('x-ech-report-features')==='2',completedHistory:productionOperationsEnvironment(env).ECH_COMPLETED_TASK_HISTORY_ENABLED===true,authorLabels:['1','2'].includes(request.headers.get('x-ech-report-features')) && productionOperationsEnvironment(env).ECH_REPORT_AUTHOR_LABELS==='true'});
  return schedule(current,parameters,fetcher);
}
