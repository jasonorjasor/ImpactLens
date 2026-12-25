// The code behind each connection, copied from the saved report.
export const EVIDENCE = {
 "Make a reset pass": [
  "fastapi_users/manager.py:379",
  "token = generate_jwt("
 ],
 "Ask for a new password": [
  "fastapi_users/router/reset.py:57",
  "await user_manager.forgot_password(user, request)"
 ],
 "Make an email check pass": [
  "fastapi_users/manager.py:299",
  "token = generate_jwt("
 ],
 "Ask to check an email": [
  "fastapi_users/router/verify.py:29",
  "await user_manager.request_verify(user, request)"
 ],
 "Make a social sign-in pass": [
  "fastapi_users/router/oauth.py:27",
  "return generate_jwt(data, secret, lifetime_seconds)"
 ],
 "Start a social sign-in": [
  "fastapi_users/router/oauth.py:68",
  "state = generate_state_token(state_data, state_secret)"
 ],
 "Link another site account": [
  "fastapi_users/router/oauth.py:202",
  "state = generate_state_token(state_data, state_secret)"
 ],
 "Make a sign-in pass": [
  "fastapi_users/authentication/strategy/jwt.py:67",
  "return generate_jwt("
 ],
 "Hand out the sign-in pass": [
  "fastapi_users/authentication/backend.py:45",
  "token = await strategy.write_token(user)"
 ],
 "Log in": [
  "fastapi_users/router/auth.py:69",
  "response = await backend.login(strategy, user)"
 ],
 "Sign in with another site": [
  "fastapi_users/router/oauth.py:150",
  "response = await backend.login(strategy, user)"
 ]
}
