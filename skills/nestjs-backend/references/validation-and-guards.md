# NestJS Validation, Guards & WebSockets Reference

## Global ValidationPipe
Configure in `main.ts`:
```ts
app.useGlobalPipes(
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }),
);
```

## Route Guards & User Context
- Apply `@UseGuards(JwtAuthGuard, RolesGuard)` at the controller or handler level.
- Extract the authenticated actor from `@Req()` / `@CurrentUser()` (`req.user.id`), never from request body or query params.

## Socket.IO Authentication
- Validate the JWT in `handleConnection(client: Socket)` using `client.handshake.auth?.token` or `Authorization` header.
- Disconnect unauthenticated sockets immediately (`client.disconnect(true)`).
- Join tenant/user-scoped rooms (`client.join(\`user:\${user.id}\`)`) and emit only to targeted rooms.
