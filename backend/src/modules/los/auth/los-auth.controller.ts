import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { readClientIp } from '../../../common/http/client-ip.util';
import { AcceptInvitationDto } from './dto/accept-invitation.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { LosLoginDto } from './dto/login.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { LosAuthService } from './los-auth.service';
import { LosAuthGuard } from './los-auth.guard';
import type { LosSessionPayload } from './los-session.service';
import { UpdatePasswordDto } from './dto/update-password.dto';

@ApiTags('LOS Auth')
@Controller('los/auth')
export class LosAuthController {
  constructor(private readonly losAuthService: LosAuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login for LOS staff users' })
  @ApiResponse({ status: 200, description: 'Login successful' })
  @ApiResponse({ status: 400, description: 'Captcha verification failed' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  login(@Req() req: Request, @Body() dto: LosLoginDto) {
    return this.losAuthService.login(dto, readClientIp(req));
  }

  @Get('invitations/:token')
  @ApiOperation({ summary: 'Validate a LOS invitation token' })
  @ApiResponse({ status: 200, description: 'Invitation token is valid' })
  @ApiResponse({ status: 410, description: 'Invitation link has expired' })
  getInvitation(@Param('token') token: string) {
    return this.losAuthService.getInvitation(token);
  }

  @Post('invitations/:token/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set the initial password for a LOS invitation' })
  @ApiResponse({ status: 200, description: 'Password set successfully' })
  @ApiResponse({ status: 410, description: 'Invitation link has expired' })
  acceptInvitation(@Param('token') token: string, @Body() dto: AcceptInvitationDto) {
    return this.losAuthService.acceptInvitation(token, dto);
  }

  @Post('password/forgot')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Email a password reset link to a LOS user' })
  @ApiResponse({ status: 200, description: 'Same response whether or not the account exists' })
  @ApiResponse({ status: 429, description: 'Too many reset requests' })
  forgotPassword(@Req() req: Request, @Body() dto: ForgotPasswordDto) {
    return this.losAuthService.requestPasswordReset(dto, req.ip);
  }

  @Get('password/reset/:token')
  @ApiOperation({ summary: 'Validate a LOS password reset token' })
  @ApiResponse({ status: 200, description: 'Reset token is valid' })
  @ApiResponse({ status: 410, description: 'Reset link is invalid or has expired' })
  getPasswordReset(@Param('token') token: string) {
    return this.losAuthService.getPasswordReset(token);
  }

  @Post('password/reset/:token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a new password from a reset link and sign out all sessions' })
  @ApiResponse({ status: 200, description: 'Password reset successfully' })
  @ApiResponse({ status: 410, description: 'Reset link is invalid or has expired' })
  resetPassword(@Param('token') token: string, @Body() dto: ResetPasswordDto) {
    return this.losAuthService.resetPassword(token, dto);
  }

  @Get('me')
  @UseGuards(LosAuthGuard)
  @ApiOperation({ summary: 'Signed-in LOS user and the current permissions of their role' })
  me(@Req() req: Request & { losUser?: LosSessionPayload }) {
    return this.losAuthService.me(req.losUser!);
  }

  @Patch('password')
  @UseGuards(LosAuthGuard)
  @ApiOperation({ summary: 'Update password for authenticated LOS user' })
  @ApiResponse({ status: 200, description: 'Password updated successfully' })
  updatePassword(@Req() req: Request & { losUser?: { userId: string } }, @Body() dto: UpdatePasswordDto) {
    return this.losAuthService.updatePassword(req.losUser!.userId, dto);
  }
}
