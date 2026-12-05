import {handleAdmin} from '../../../lib/admin/handler.js';
export const onRequest=({request,env})=>handleAdmin('fictional-badge',request,env);
