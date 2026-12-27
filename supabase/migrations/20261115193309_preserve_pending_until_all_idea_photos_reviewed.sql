create or replace function public.finish_idea_image_moderation_task(
 p_queue_id uuid,p_state text,p_reason_code text default null,p_reason text default null,p_retry_seconds integer default null
) returns boolean language plpgsql security definer set search_path=pg_catalog,public,private as $function$
declare v_idea_id uuid;v_image_path text;v_remaining integer;v_pending integer;
begin
 if p_state not in('approved','rejected','retry','manual_review','failed') then raise exception 'invalid_idea_image_moderation_state' using errcode='22023'; end if;
 select q.idea_id,q.image_path into v_idea_id,v_image_path from private.idea_image_moderation_queue q where q.id=p_queue_id for update;
 if v_idea_id is null then return false; end if;
 if p_state='rejected' then
   update public.ideas set image_paths=array_remove(image_paths,v_image_path),ai_reason=coalesce(nullif(p_reason,''),'Фото не прошло проверку безопасности.')
   where id=v_idea_id and ai_status='pending';
 elsif p_state='manual_review' then
   update public.ideas set ai_reason='Фото ожидает ручной проверки Совета.' where id=v_idea_id and ai_status='pending';
 elsif p_state='failed' then
   update public.ideas set image_paths=array_remove(image_paths,v_image_path),ai_reason='Не удалось проверить фото; оно удалено из предложения.'
   where id=v_idea_id and ai_status='pending';
 elsif p_state='retry' then
   update public.ideas set ai_reason='Фото сохранено приватно; проверка будет повторена автоматически.' where id=v_idea_id and ai_status='pending';
 else
   update public.ideas set ai_reason='Фото прошло автоматическую проверку.' where id=v_idea_id and ai_status='pending';
 end if;
 select cardinality(image_paths) into v_remaining from public.ideas where id=v_idea_id;
 select count(*) into v_pending from private.idea_image_moderation_queue
 where idea_id=v_idea_id and id<>p_queue_id and status in('queued','processing','retry','manual_review');
 if coalesce(v_remaining,0)=0 or (p_state='approved' and coalesce(v_pending,0)=0) then
   update public.ideas set ai_status='approved' where id=v_idea_id and ai_status='pending';
 end if;
 update private.idea_image_moderation_queue set status=p_state,
 next_attempt_at=case when p_state='retry' then now()+make_interval(secs=>greatest(300,least(coalesce(p_retry_seconds,3600),604800))) else next_attempt_at end,
 locked_until=null,last_reason_code=left(coalesce(p_reason_code,''),80),last_reason=left(coalesce(p_reason,''),180),updated_at=now()
 where id=p_queue_id;
 return true;
end;$function$;
revoke all on function public.finish_idea_image_moderation_task(uuid,text,text,text,integer) from public,anon,authenticated;
grant execute on function public.finish_idea_image_moderation_task(uuid,text,text,text,integer) to service_role;
