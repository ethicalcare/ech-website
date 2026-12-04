import {handleFamily} from '../../../lib/admin/family-service.js';
export const onRequest=context=>handleFamily(context.request,context.env);
