import { isSystemAdmin } from "../services/requestScope";
import { errorDetails } from "../services/diagnostics";
import { isAdmin, isParticipant, isArchived, archivedResponse } from "../services/permissions";
import { signatureFailure } from '../services/signatureError';
import { notificationName } from '../services/notificationName';
import {
	app,
	HttpRequest,
	HttpResponseInit,
	InvocationContext
} from '@azure/functions';
import { DefaultAzureCredential } from '@azure/identity';
import { TableClient, odata } from '@azure/data-tables';
import { resourceName, resourceSuffix } from '../stores/resourceNames';
import { doSignatureVerification } from '../services/doSignatureVerification';
import { doUpsertRelation } from '../services/doUpsertRelation';
import { doGuidsToPrivate } from '../services/doGuidsToPrivate';
import { doCompleteMatch } from '../services/doCompleteMatch';
import { doCompetitorUsers } from '../services/doCompetitorUsers';
import { doSendPush } from '../services/doSendPush';
import { removeCurrentTeamMember } from '../services/groupTeams';
import { rankedTeamMembers, saveTeamRankOrder } from '../services/teamRelations';

const client = new TableClient(
	`https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`,
	'guids',
	new DefaultAzureCredential()
);
type Row = Record<string, any>;
const attrs = ({ partitionKey, rowKey, timestamp, etag, ...rest }: Row) => rest;
async function get(pk: string, rk: string): Promise<Row | undefined> {
	try {
		return await client.getEntity(pk, rk);
	} catch (error: any) {
		if (error.statusCode === 404) return undefined;
		throw error;
	}
}
async function links(id: string): Promise<Row[]> {
	const result = [];
	for await (const row of client.listEntities({
		queryOptions: { filter: odata`PartitionKey eq ${id}` }
	}))
		result.push(row);
	return result;
}
const admin = isAdmin;
const reply = (
	status: number,
	message: string,
	subject?: string
): HttpResponseInit => ({
	status,
	jsonBody: { success: status < 400, message, ...(subject ? { subject } : {}) }
});

export async function membershipAction(
	request: HttpRequest,
	context: InvocationContext,
	type: 'ladder' | 'team' | 'group',
	action: 'away' | 'return' | 'leave',
	removeMember = false
): Promise<HttpResponseInit> {
	const id = request.params[`${type}_id`];
	let body;
	try {
		body = await request.json();
	} catch {
		return reply(400, 'The request could not be read. Please try again');
	}
	const { caller_id, device_id, signature } = body ?? {};
	if (
		typeof caller_id !== 'string' ||
		(!caller_id.startsWith('bot_') && (!caller_id.startsWith('user_') || typeof device_id !== 'string' || !device_id)) ||
		typeof signature !== 'string' ||
		!signature ||
		!id?.startsWith(`${type}_`)
	)
		return reply(400, 'The membership request could not be verified');
	try {
		await doSignatureVerification(
			{ body, callerId: caller_id, deviceId: device_id, url: request.url, signature },
			context
		);
	} catch (error) {
		return signatureFailure(error);
	}
	const target = removeMember || isSystemAdmin() ? body?.data?.user_id : caller_id;
	if (typeof target !== 'string' || !target.startsWith('user_')) return reply(400, 'Select a member');
	if (removeMember && !isSystemAdmin() && !isAdmin(await get(id, caller_id)))
		return reply(403, 'Only a group admin can remove a member');
	return updateMembership(id, target, type, action, context, removeMember ? caller_id : undefined);
}

// Account deletion already verified the owner and arranged a replacement administrator.
export async function leaveForAccountDeletion(
	id: string, target: string, type: 'ladder' | 'team' | 'group', context: InvocationContext
) {
	return updateMembership(id, target, type, 'leave', context, undefined, true);
}

async function updateMembership(
	id: string, target: string, type: 'ladder' | 'team' | 'group',
	action: 'away' | 'return' | 'leave', context: InvocationContext,
	removeMember?: string, deleting = false
) {
	if (!deleting && type === 'team' && (await links(id)).some(row => row.rowKey.startsWith('group_')))
		return reply(409, 'Manage membership on the group page');

	const entity = await get(type, id);
	if (isArchived(entity)) return archivedResponse(type);
	if (!entity) return reply(404, `${type[0].toUpperCase() + type.slice(1)} not found`);
	const mine = await get(id, target);
	if (mine?.state === 'rejecting') return reply(409, 'The join request is being removed');
	if (!mine || mine.state === 'left')
		return reply(409, `No membership found for this ${type}`);

	const busyUntil = Math.max(
		Number(entity.operation_guard) || 0,
		Number(entity.operation_until) || 0
	);
	if (busyUntil > Date.now())
		return reply(409, 'Another update is in progress. Refresh and try again');
	try {
		await client.updateEntity(
			{ partitionKey: type, rowKey: id, operation_guard: Date.now() + 180000 },
			'Merge',
			{ etag: entity.etag }
		);
	} catch (error: any) {
		if (error.statusCode === 412 || error.statusCode === 409)
			return reply(409, 'Another update is in progress. Refresh and try again');
		throw error;
	}
	try {
		if (removeMember && !isSystemAdmin() && !isAdmin(await get(id, removeMember)))
			return reply(403, 'Only a group admin can remove a member');
		const current = await get(id, target);
		if (current?.state === 'rejecting') return reply(409, 'The join request is being removed');
		if (!current || current.state === 'left')
			return reply(409, `No membership found for this ${type}`);
		const response = await changeMembership(
			id,
			context,
			type,
			action,
			entity,
			current,
			target,
			deleting
		);
		return removeMember && response.status === 200 ? reply(200, 'Member removed from the group', id) : response;
	} finally {
		try {
			await client.updateEntity(
				{ partitionKey: type, rowKey: id, operation_guard: 0 },
				'Merge'
			);
		} catch (error) {
			context.warn('Membership operation guard release failed', errorDetails(error));
		}
	}
}

async function changeMembership(
	id: string,
	context: InvocationContext,
	type: 'ladder' | 'team' | 'group',
	action: 'away' | 'return' | 'leave',
	entity: Row,
	mine: Row,
	caller_id: string,
	deleting: boolean
): Promise<HttpResponseInit> {
	const all = await links(id);
	let competitor = caller_id;
	let users = [caller_id];
	if (type === 'ladder' && entity.format === 'doubles') {
		for (const pair of all.filter(
			(row) => row.rowKey.startsWith('pair_') && row.is_participant === true
		)) {
			const members = await doCompetitorUsers(client, pair.rowKey);
			if (members.includes(caller_id)) {
				competitor = pair.rowKey;
				users = members;
				break;
			}
		}
	}
	const leaving = deleting ? [caller_id] : users;
	if (
		action === 'leave' &&
		all.some((row) => leaving.includes(row.rowKey) && admin(row)) &&
		!all.some(
			(row) =>
				row.rowKey.startsWith('user_') &&
				!leaving.includes(row.rowKey) &&
				admin(row)
		)
	)
		return reply(409, `The last ${type} administrator cannot leave`);
	if (
		action !== 'leave' &&
		(type !== 'ladder' ||
			!isParticipant(mine) ||
			(entity.format === 'doubles' && competitor === caller_id))
	)
		return reply(
			409,
			'Only a current ladder participant can change away status'
		);
	if (action === 'away' && mine.state === 'away')
		return reply(409, 'Already marked as away');
	if (action === 'return' && mine.state !== 'away')
		return reply(409, 'Away status is already off');

	const notifications = [];
	let callerName: string | undefined;
	if (type === 'ladder' && action !== 'return') {
		for (const link of (await links(competitor)).filter((row) =>
			row.rowKey.startsWith('match_')
		)) {
			const match = await get('match', link.rowKey);
			if (!['pending', 'active'].includes(match?.state)) continue;
			// Only matches on this ladder; personal history may include other ladders.
			if (!(await links(link.rowKey)).some((row) => row.rowKey === id))
				continue;
			const result = await doCompleteMatch(
				{ matchId: link.rowKey, forfeiterId: competitor },
				context
			);
			if (!result.ok) return reply(result.status, result.message);
			callerName ??= await notificationName(client, caller_id);
			notifications.push({
				userIds: result.userIds!,
				exceptUserId: caller_id,
				heading: result.matchName!,
				content: `${callerName} ${action === 'away' ? 'went away' : 'left the ladder'}. Match forfeited.`,
				path: `match/${link.rowKey}`,
				collapseId: link.rowKey
			});
		}
	}
	if (action === 'leave') {
		if (type === 'group' && !deleting) await removeCurrentTeamMember(id, caller_id);
		if (type === 'ladder') {
			const current = attrs((await get(id, competitor)) ?? {});
			delete current.rank;
			delete current.points;
			await doUpsertRelation(id, competitor, {
				...current,
				is_participant: false,
				state: deleting && competitor !== caller_id ? 'retired' : 'left'
			});
			const rankedType = entity.format === 'doubles' ? 'pair_' : 'user_';
			const standings = (await links(id))
				.filter(
					(row) =>
						row.rowKey.startsWith(rankedType) && row.is_participant === true
				)
				.sort((a, b) => Number(a.rank) - Number(b.rank));
			for (const [index, row] of standings.entries())
				if (row.rank !== index + 1)
					await doUpsertRelation(id, row.rowKey, {
						...attrs(row),
						rank: index + 1
					});
		}
		if (type === 'team' && Number(mine.rank) > 0)
			await saveTeamRankOrder(id, rankedTeamMembers(all).filter((row) => row.rowKey !== caller_id));
		for (const user of users) {
			const membership = attrs((await get(id, user)) ?? {});
			delete membership.rank;
			delete membership.points;
			if (deleting && user !== caller_id) {
				await doUpsertRelation(id, user, { ...membership, is_participant: false, state: 'pending' });
				continue;
			}
			delete membership.role;
			await doUpsertRelation(id, user, {
				...membership,
				is_admin: false,
				is_participant: false,
				is_member: false,
				state: 'left'
			});
			if (type === 'team') {
				for (const round of all.filter((row) =>
					row.rowKey.startsWith('round_')
				)) {
					if ((await get('round', round.rowKey))?.state === 'complete')
						continue;
					const availability = await get(round.rowKey, user);
					if (availability)
						await doUpsertRelation(round.rowKey, user, {
							...attrs(availability),
							role: 'unavailable'
						});
				}
			}
		}
	} else {
		const personal = attrs((await get(id, caller_id)) ?? {});
		await doUpsertRelation(id, caller_id, {
			...personal,
			state:
				action === 'away'
					? 'away'
					: competitor === caller_id
						? 'cooling'
						: 'active'
		});
		if (competitor !== caller_id) {
			const pair = attrs((await get(id, competitor)) ?? {});
			const stillAway = (
				await Promise.all(users.map((user) => get(id, user)))
			).some((row) => row?.state === 'away');
			await doUpsertRelation(id, competitor, {
				...pair,
				state: stillAway ? 'away' : 'cooling'
			});
		}
	}
	if (!deleting) await doGuidsToPrivate();
	for (const notification of notifications)
		await doSendPush(notification, context);
	return reply(
		200,
		action === 'leave'
			? `Left the ${type}`
			: action === 'away'
				? 'Away status enabled'
				: entity.format === 'doubles'
					? (await get(id, competitor))?.state === 'away'
						? 'Away status cleared. The doubles partner is still away'
						: 'Away status cleared. The pair is in the waiting period before the next challenge'
					: 'Away status cleared. The waiting period before the next challenge has started',
		id
	);
}
app.http('ladderLeave', {
	methods: ['POST'],
	route: 'ladder/{ladder_id}/leave',
	authLevel: 'anonymous',
	handler: (request, context) =>
		membershipAction(request, context, 'ladder', 'leave')
});
app.http('ladderReturn', {
	methods: ['POST'],
	route: 'ladder/{ladder_id}/return',
	authLevel: 'anonymous',
	handler: (request, context) =>
		membershipAction(request, context, 'ladder', 'return')
});
